import type { FileChange } from "./types.ts";

const TEST_FILE_PATTERN =
	/(?:^|\/)(?:tests?|__tests__|specs?)\/|\.(?:test|spec)\.[a-z0-9]+$/i;

const EXPORT_DECL_PATTERN =
	/^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|const|let|class|interface|type)\s+([A-Za-z0-9_]+)/;

const PROPERTY_DECL_PATTERN = /^\s*(?:readonly\s+)?([A-Za-z0-9_]+)\s*:\s*[^=]/;

const SQL_BREAKING_PATTERNS: ReadonlyArray<{ pattern: RegExp; label: string }> =
	[
		{ pattern: /\bDROP\s+TABLE\b/i, label: "SQL DROP TABLE" },
		{ pattern: /\bDROP\s+COLUMN\b/i, label: "SQL DROP COLUMN" },
		{
			pattern: /\bALTER\s+COLUMN\b.*\bTYPE\b/i,
			label: "SQL ALTER COLUMN TYPE",
		},
		{
			pattern: /\bNOT\s+NULL\b/i,
			label: "Non-null constraint without migration guard",
		},
		{ pattern: /\bRENAME\s+COLUMN\b/i, label: "SQL RENAME COLUMN" },
	];

const TEST_ASSERTION_PATTERN =
	/\b(?:it|test|describe|assert(?:\.[a-zA-Z0-9_]+)?|expect|def\s+test_)\s*\(/;

function normalizeDiffPath(rawPath: string): string {
	return rawPath
		.replace(/^a\//, "")
		.replace(/^b\//, "")
		.replace(/^\/+/, "")
		.trim();
}

export function isTestFilePath(filePath: string): boolean {
	return TEST_FILE_PATTERN.test(filePath.replace(/\\/g, "/"));
}

interface RawFileBuffer {
	path: string;
	removedLines: string[];
	addedLines: string[];
}

function finalizeFileBuffer(buf: RawFileBuffer): FileChange {
	const isTestFile = isTestFilePath(buf.path);
	const removedExportsMap = new Map<string, string>();
	const addedExportsMap = new Map<string, string>();
	const removedProps = new Set<string>();
	const addedProps = new Set<string>();
	const touchedSymbols = new Set<string>();
	const schemaBreakingChanges: string[] = [];

	for (const line of buf.removedLines) {
		const expMatch = line.match(EXPORT_DECL_PATTERN);
		if (expMatch) {
			const sym = expMatch[1];
			removedExportsMap.set(sym, line.trim());
			touchedSymbols.add(sym);
		}
		const propMatch = line.match(PROPERTY_DECL_PATTERN);
		if (propMatch && !line.includes("//")) {
			removedProps.add(propMatch[1]);
		}
		if (
			/\b\/v\d+\/[a-zA-Z0-9_/{}-]+/.test(line) &&
			buf.path.match(/\.(?:ya?ml|json)$/i)
		) {
			schemaBreakingChanges.push(
				`Removed API endpoint definition: ${line.trim()}`,
			);
		}
	}

	let addedTestAssertions = 0;
	for (const line of buf.addedLines) {
		const expMatch = line.match(EXPORT_DECL_PATTERN);
		if (expMatch) {
			const sym = expMatch[1];
			addedExportsMap.set(sym, line.trim());
			touchedSymbols.add(sym);
		}
		const propMatch = line.match(PROPERTY_DECL_PATTERN);
		if (propMatch && !line.includes("//")) {
			addedProps.add(propMatch[1]);
		}
		if (isTestFile && TEST_ASSERTION_PATTERN.test(line)) {
			addedTestAssertions += 1;
		}
		if (!isTestFile) {
			for (const { pattern, label } of SQL_BREAKING_PATTERNS) {
				if (pattern.test(line)) {
					// Allow adding NOT NULL only if DEFAULT is explicitly present on same statement
					if (label.startsWith("Non-null") && /\bDEFAULT\b/i.test(line)) {
						continue;
					}
					schemaBreakingChanges.push(`${label}: ${line.trim()}`);
				}
			}
		}
	}

	const removedExports: string[] = [];
	const modifiedSignatures: string[] = [];

	for (const [sym, oldSig] of removedExportsMap.entries()) {
		const newSig = addedExportsMap.get(sym);
		if (!newSig) {
			removedExports.push(sym);
		} else if (oldSig !== newSig) {
			modifiedSignatures.push(sym);
		}
	}

	for (const prop of removedProps) {
		if (!addedProps.has(prop)) {
			modifiedSignatures.push(`removed-field:${prop}`);
		}
	}

	// Detect removed OpenAPI / JSON Schema required fields
	if (
		buf.path.match(
			/(?:schema|openapi|contract|migration).*\.(?:ya?ml|json|sql|ts)$/i,
		)
	) {
		for (const line of buf.removedLines) {
			const m = line.match(/^\s*-\s*([A-Za-z0-9_]+)\s*$/);
			if (m && !buf.addedLines.some((a) => a.trim() === `- ${m[1]}`)) {
				schemaBreakingChanges.push(`Contract key changed/removed: ${m[1]}`);
			}
		}
	}

	return {
		path: buf.path,
		isTestFile,
		linesAdded: buf.addedLines.length,
		linesDeleted: buf.removedLines.length,
		removedExports: removedExports.sort(),
		modifiedSignatures: Array.from(new Set(modifiedSignatures)).sort(),
		schemaBreakingChanges: Array.from(new Set(schemaBreakingChanges)).sort(),
		addedTestAssertions,
		touchedSymbols: Array.from(touchedSymbols).sort(),
	};
}

/**
 * Parses a git unified diff string into structured FileChange metrics with
 * breaking-change detection for TypeScript exports, interface fields, SQL DDL,
 * and OpenAPI/JSON contracts.
 */
export function parseUnifiedDiff(rawDiff: string): FileChange[] {
	if (!rawDiff || !rawDiff.trim()) {
		return [];
	}

	const lines = rawDiff.replace(/\r\n/g, "\n").split("\n");
	const buffers: RawFileBuffer[] = [];
	let current: RawFileBuffer | null = null;

	for (const line of lines) {
		if (line.startsWith("diff --git ")) {
			if (current) {
				buffers.push(current);
			}
			const parts = line.trim().split(/\s+/);
			const rawTarget = parts[3] || parts[2] || "unknown";
			current = {
				path: normalizeDiffPath(rawTarget),
				removedLines: [],
				addedLines: [],
			};
			continue;
		}

		if (line.startsWith("+++ ")) {
			const p = line.slice(4).trim();
			if (p !== "/dev/null") {
				const clean = normalizeDiffPath(p);
				if (!current) {
					current = { path: clean, removedLines: [], addedLines: [] };
				} else if (current.path === "unknown") {
					current.path = clean;
				}
			}
			continue;
		}

		if (
			line.startsWith("--- ") ||
			line.startsWith("@@ ") ||
			line.startsWith("index ")
		) {
			continue;
		}

		if (!current) {
			continue;
		}

		if (line.startsWith("-") && !line.startsWith("---")) {
			current.removedLines.push(line.slice(1));
		} else if (line.startsWith("+") && !line.startsWith("+++")) {
			current.addedLines.push(line.slice(1));
		}
	}

	if (current) {
		buffers.push(current);
	}

	return buffers.map(finalizeFileBuffer);
}

/**
 * Computes normalized base change severity in [0, 1] for a single file change.
 * Pure test-file edits return 0.0 so test additions never inflate production blast.
 */
export function computeFileBaseSeverity(change: FileChange): number {
	if (change.isTestFile) {
		return 0;
	}
	const churn = Math.min(1.0, (change.linesAdded + change.linesDeleted) / 120);
	const raw =
		0.15 +
		(change.removedExports.length > 0 ? 0.35 : 0) +
		(change.modifiedSignatures.length > 0 ? 0.25 : 0) +
		(change.schemaBreakingChanges.length > 0 ? 0.45 : 0) +
		0.12 * churn;
	return Math.min(1.0, Number(raw.toFixed(6)));
}
