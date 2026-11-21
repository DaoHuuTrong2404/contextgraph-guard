import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

function assertExists(relPath: string): void {
	const full = path.join(ROOT, relPath);
	assert.ok(fs.existsSync(full), `Missing referenced file: ${relPath}`);
}

function checkManifest(
	manifestRelPath: string,
	appRootRel: string,
	forbidSiteAndBitbucketMix: boolean,
): void {
	const manifestPath = path.join(ROOT, manifestRelPath);
	const raw = fs.readFileSync(manifestPath, "utf8");

	// 1. Check scope boundary (workspace vs site scopes cannot mix in Forge)
	const hasBitbucketScope = /:bitbucket\b/.test(raw);
	const hasSiteScope = /\bread:jira-work\b|\bread:confluence-content/.test(raw);
	if (forbidSiteAndBitbucketMix) {
		assert.ok(
			!(hasBitbucketScope && hasSiteScope),
			`${manifestRelPath} mixes Bitbucket & Jira/Confluence scopes!`,
		);
	}

	// 2. Check all resources paths exist on disk
	for (const m of raw.matchAll(/^\s*path:\s*([^\s#]+)/gm)) {
		assertExists(path.join(appRootRel, m[1]));
	}

	// 3. Check rovo:skill source.dir contains SKILL.md
	for (const m of raw.matchAll(/^\s*dir:\s*([^\s#]+)/gm)) {
		assertExists(path.join(appRootRel, m[1], "SKILL.md"));
	}

	// 4. Check all function handlers resolve to actual exported TS functions
	for (const m of raw.matchAll(
		/^\s*handler:\s*([A-Za-z0-9_./-]+)\.([A-Za-z0-9_]+)/gm,
	)) {
		const fileStem = m[1];
		const exportName = m[2];
		const tsFile = path.join(ROOT, appRootRel, "src", `${fileStem}.ts`);
		assert.ok(fs.existsSync(tsFile), `Handler source file missing: ${tsFile}`);
		const content = fs.readFileSync(tsFile, "utf8");
		const exportPattern = new RegExp(
			`export\\s+(?:async\\s+function|const|function)\\s+${exportName}\\b`,
		);
		assert.ok(
			exportPattern.test(content),
			`Missing export '${exportName}' in ${tsFile}`,
		);
	}

	// 5. Check rovo:agent actions, rovo:mcp tools, and rovo:skill action deps reference declared actions
	const actionKeys = new Set(
		Array.from(
			raw.matchAll(
				/action:\s*\n(?:\s+-[\s\S]*?)?(?=\n\s+[a-zA-Z]+:|\npermissions:|\nresources:)/g,
			),
		).flatMap((block) =>
			Array.from(block[0].matchAll(/^\s*-\s*key:\s*([^\s#]+)/gm)).map(
				(x) => x[1],
			),
		),
	);
	// Fallback simple line match inside action section
	const actionSection =
		raw.split(/\n  action:\s*\n/)[1]?.split(/\n  [a-z]+:/)[0] || "";
	for (const m of actionSection.matchAll(/^\s*-\s*key:\s*([^\s#]+)/gm)) {
		actionKeys.add(m[1]);
	}

	for (const keyRefMatch of raw.matchAll(/^\s*-\s*action:\s*([^\s#]+)/gm)) {
		assert.ok(
			actionKeys.has(keyRefMatch[1]),
			`Undeclared action dependency: ${keyRefMatch[1]}`,
		);
	}
}

checkManifest("manifest.yml", ".", true);
checkManifest("bitbucket-app/manifest.yml", "bitbucket-app", true);

console.log(
	JSON.stringify(
		{
			manifestValidation: "PASS",
			manifestsChecked: ["manifest.yml", "bitbucket-app/manifest.yml"],
			scopeIsolationVerified: true,
			allHandlersAndResourcesPresent: true,
		},
		null,
		2,
	),
);
