import { parseUnifiedDiff } from "./diffParser.ts";
import { DEFAULT_GATE_POLICY, propagateBlastRadius } from "./graphAnalyzer.ts";
import type {
	AnalysisInput,
	BlastRadiusReport,
	ConfluenceAdrConstraint,
	ContractViolation,
	CrossTeamImpact,
	FileChange,
	GatePolicyConfig,
	MergeDecision,
	ScoreBreakdown,
	ServiceTier,
	Severity,
} from "./types.ts";

function tierMultiplier(tier: ServiceTier | undefined): number {
	if (tier === "tier-0") return 1.5;
	if (tier === "tier-1") return 1.2;
	return 1.0;
}

function round2(n: number): number {
	return Math.round(n * 100) / 100;
}

function hasMigrationAuthorization(input: AnalysisInput): boolean {
	return input.jiraIssues.some((issue) => {
		const labels = issue.labels.map((l) => l.toLowerCase());
		return (
			labels.includes("migration-approved") ||
			labels.includes("breaking-change-approved") ||
			issue.issueType.toLowerCase() === "rfc"
		);
	});
}

function evaluateAdrViolations(
	input: AnalysisInput,
	fileChanges: FileChange[],
	impactedNodeIds: Set<string>,
	externalTeamCount: number,
): ContractViolation[] {
	const violations: ContractViolation[] = [];
	const totalRemovedExports = fileChanges.reduce(
		(acc, f) => acc + f.removedExports.length,
		0,
	);
	const totalModifiedSigs = fileChanges.reduce(
		(acc, f) => acc + f.modifiedSignatures.length,
		0,
	);
	const totalSchemaBreaking = fileChanges.reduce(
		(acc, f) => acc + f.schemaBreakingChanges.length,
		0,
	);
	const migrationAuthorized = hasMigrationAuthorization(input);
	const hasIdempotencySignal = fileChanges.some(
		(f) =>
			!f.isTestFile &&
			/idempot|checkout|payment|billing/i.test(f.path) &&
			(f.removedExports.length > 0 || f.modifiedSignatures.length > 0),
	);

	for (const adr of input.adrs) {
		if (adr.status !== "ACCEPTED") {
			continue;
		}
		const overlappingNode = adr.boundNodeIds.find((nid) =>
			impactedNodeIds.has(nid),
		);
		if (!overlappingNode) {
			continue;
		}

		if (
			adr.ruleCode === "NO_BREAKING_SCHEMA_WITHOUT_MIGRATION" &&
			totalSchemaBreaking > 0 &&
			!migrationAuthorized
		) {
			violations.push({
				ruleCode: adr.ruleCode,
				adrPageId: adr.pageId,
				adrTitle: adr.title,
				hardBlock: adr.hardBlock,
				nodeId: overlappingNode,
				reason: `Schema breaking change detected (${totalSchemaBreaking} destructive change(s)) touching ${overlappingNode} without a Jira 'migration-approved' label or RFC ticket.`,
				remediation:
					"Add dual-write/expand-contract migration stage and attach Jira ticket labeled migration-approved.",
			});
		} else if (
			adr.ruleCode === "ZERO_DOWNTIME_DEPLOY_REQUIRED" &&
			totalSchemaBreaking > 0 &&
			!migrationAuthorized
		) {
			violations.push({
				ruleCode: adr.ruleCode,
				adrPageId: adr.pageId,
				adrTitle: adr.title,
				hardBlock: adr.hardBlock,
				nodeId: overlappingNode,
				reason: `Zero-downtime deploy invariant on ${overlappingNode} violated by unguarded destructive schema DDL.`,
				remediation:
					"Split change into backward-compatible expand PR, backfill job, then contract PR after consumer rollout.",
			});
		} else if (
			adr.ruleCode === "FORBIDDEN_PUBLIC_EXPORT_REMOVAL" &&
			totalRemovedExports > 0
		) {
			violations.push({
				ruleCode: adr.ruleCode,
				adrPageId: adr.pageId,
				adrTitle: adr.title,
				hardBlock: adr.hardBlock,
				nodeId: overlappingNode,
				reason: `Removed ${totalRemovedExports} public exported symbol(s) bound by frozen API contract ${adr.title}.`,
				remediation:
					"Keep deprecated re-export shim for at least one release cycle or bump major contract version.",
			});
		} else if (
			adr.ruleCode === "IDEMPOTENCY_GUARD_REQUIRED" &&
			hasIdempotencySignal
		) {
			violations.push({
				ruleCode: adr.ruleCode,
				adrPageId: adr.pageId,
				adrTitle: adr.title,
				hardBlock: adr.hardBlock,
				nodeId: overlappingNode,
				reason: `Modified payment/idempotency contract signature on ${overlappingNode} (${totalModifiedSigs} signature delta(s)).`,
				remediation:
					"Preserve idempotency-key header handling and verify replay safety in integration tests.",
			});
		} else if (
			adr.ruleCode === "MULTI_TEAM_SIGNOFF_REQUIRED" &&
			externalTeamCount >= 2 &&
			(totalRemovedExports > 0 ||
				totalModifiedSigs > 0 ||
				totalSchemaBreaking > 0)
		) {
			violations.push({
				ruleCode: adr.ruleCode,
				adrPageId: adr.pageId,
				adrTitle: adr.title,
				hardBlock: adr.hardBlock,
				nodeId: overlappingNode,
				reason: `Breaking interface change impacts ${externalTeamCount} downstream teams requiring cross-team ADR sign-off.`,
				remediation:
					"Request review from all impacted team leads listed in Teamwork Graph blast section.",
			});
		}
	}

	return violations;
}

/**
 * Computes full BlastRadiusReport across dependency graph propagation, AST/diff
 * contract analysis, Confluence ADR compliance, Teamwork Graph team reach, and test coverage.
 */
export function analyzeContextGraph(input: AnalysisInput): BlastRadiusReport {
	const policy: GatePolicyConfig = { ...DEFAULT_GATE_POLICY, ...input.policy };
	const fileChanges =
		input.fileChanges && input.fileChanges.length > 0
			? input.fileChanges
			: parseUnifiedDiff(input.rawDiff || "");

	const propagation = propagateBlastRadius(
		input.nodes,
		input.edges,
		fileChanges,
		policy,
	);

	const allImpacted = [
		...propagation.directImpactedNodes,
		...propagation.transitiveImpactedNodes,
	];
	const impactedNodeSet = new Set(allImpacted.map((d) => d.nodeId));

	// 1. Structural Reach Score (0..30)
	let weightedReachSum = 0;
	for (const item of allImpacted) {
		weightedReachSum += item.impactScore * tierMultiplier(item.tier);
	}
	const touchedCyclesCount = propagation.cyclesDetected.filter((scc) =>
		scc.some((nid) => impactedNodeSet.has(nid)),
	).length;

	const structuralReachScore = round2(
		Math.min(
			30,
			30 * (1 - Math.exp(-0.42 * weightedReachSum)) +
				Math.min(3, 1.5 * touchedCyclesCount),
		),
	);

	// 2. API & Schema Contract Breaking Score (0..25)
	const removedExportsCount = fileChanges.reduce(
		(s, f) => s + (f.isTestFile ? 0 : f.removedExports.length),
		0,
	);
	const modifiedSignaturesCount = fileChanges.reduce(
		(s, f) => s + (f.isTestFile ? 0 : f.modifiedSignatures.length),
		0,
	);
	const schemaBreakingCount = fileChanges.reduce(
		(s, f) => s + (f.isTestFile ? 0 : f.schemaBreakingChanges.length),
		0,
	);
	const hasImpactedContractWithConsumers = allImpacted.some((item) => {
		const isContract = item.kind === "api-contract" || item.kind === "schema";
		const hasConsumers =
			(propagation.downstreamCounts.get(item.nodeId) || 0) > 0;
		return isContract && hasConsumers && item.impactScore >= 0.2;
	});

	const apiContractBreakingScore = round2(
		Math.min(
			25,
			removedExportsCount * 10 +
				modifiedSignaturesCount * 6 +
				schemaBreakingCount * 14 +
				(hasImpactedContractWithConsumers ? 4 : 0),
		),
	);

	// Cross-team blast calculation (Teamwork Graph ownership)
	const teamMap = new Map(input.teams.map((t) => [t.teamId, t]));
	const teamBuckets = new Map<string, { nodes: string[]; maxImpact: number }>();

	for (const item of allImpacted) {
		if (item.impactScore < 0.2 || !item.ownerTeamId) {
			continue;
		}
		const bucket = teamBuckets.get(item.ownerTeamId) || {
			nodes: [],
			maxImpact: 0,
		};
		bucket.nodes.push(item.nodeId);
		bucket.maxImpact = Math.max(bucket.maxImpact, item.impactScore);
		teamBuckets.set(item.ownerTeamId, bucket);
	}

	const crossTeamBlast: CrossTeamImpact[] = [];
	for (const [teamId, bucket] of teamBuckets.entries()) {
		if (teamId === input.authorTeamId) {
			continue;
		}
		const meta = teamMap.get(teamId);
		crossTeamBlast.push({
			teamId,
			teamName: meta ? meta.teamName : teamId,
			leadHandle: meta ? meta.leadHandle : "@team-lead",
			onCallLoad: meta ? meta.onCallLoad : "NORMAL",
			impactedNodeIds: bucket.nodes.sort(),
			maxImpact: round2(bucket.maxImpact),
		});
	}
	crossTeamBlast.sort(
		(a, b) => b.maxImpact - a.maxImpact || a.teamId.localeCompare(b.teamId),
	);

	// 3. Confluence ADR Drift Score (0..20)
	const contractViolations = evaluateAdrViolations(
		input,
		fileChanges,
		impactedNodeSet,
		crossTeamBlast.length,
	);
	const adrDriftScore = round2(Math.min(20, contractViolations.length * 10));
	const hardInvariantViolated = contractViolations.some((v) => v.hardBlock);

	// 4. Cross-Team Coordination & Incident Exposure Score (0..15)
	const blockingIssuesCount = input.jiraIssues.reduce(
		(sum, issue) => sum + issue.blockedIssueKeys.length,
		0,
	);
	const activeIncidentLinks = input.jiraIssues.reduce(
		(sum, issue) => sum + issue.activeIncidentLinks,
		0,
	);
	const elevatedOnCallTeams = crossTeamBlast.filter(
		(t) => t.onCallLoad === "ELEVATED" || t.onCallLoad === "CRITICAL",
	).length;

	const crossTeamCoordinationScore = round2(
		Math.min(
			15,
			crossTeamBlast.length * 4 +
				blockingIssuesCount * 3 +
				activeIncidentLinks * 4 +
				elevatedOnCallTeams * 1,
		),
	);

	// 5. Verification & Test Coverage Gap Score (0..10)
	const prodFilesChanged = fileChanges.filter((f) => !f.isTestFile).length;
	const testFilesChanged = fileChanges.filter((f) => f.isTestFile).length;
	const addedTestAssertions = fileChanges.reduce(
		(sum, f) => sum + f.addedTestAssertions,
		0,
	);
	const missingAcceptanceCriteria =
		input.jiraIssues.length === 0 ||
		input.jiraIssues.some((i) => !i.hasAcceptanceCriteria);

	let verificationGapScore = 0;
	if (prodFilesChanged > 0) {
		if (testFilesChanged === 0) {
			verificationGapScore = apiContractBreakingScore > 0 ? 10 : 7;
		} else if (addedTestAssertions < prodFilesChanged) {
			verificationGapScore = 4;
		}
		if (missingAcceptanceCriteria) {
			verificationGapScore = Math.min(10, verificationGapScore + 2);
		}
	}
	verificationGapScore = round2(verificationGapScore);

	const scoreBreakdown: ScoreBreakdown = {
		structuralReachScore,
		apiContractBreakingScore,
		adrDriftScore,
		crossTeamCoordinationScore,
		verificationGapScore,
	};

	const rawScore = round2(
		Math.min(
			100,
			structuralReachScore +
				apiContractBreakingScore +
				adrDriftScore +
				crossTeamCoordinationScore +
				verificationGapScore,
		),
	);
	const riskScore = Math.round(rawScore);

	let severity: Severity = "LOW";
	if (riskScore >= policy.blockThreshold || hardInvariantViolated) {
		severity = "CRITICAL";
	} else if (riskScore >= 60) {
		severity = "HIGH";
	} else if (riskScore >= policy.warnThreshold) {
		severity = "MEDIUM";
	}

	let mergeDecision: MergeDecision = "PASS";
	if (
		riskScore >= policy.blockThreshold ||
		hardInvariantViolated ||
		(policy.blockOnHigh && severity === "HIGH")
	) {
		mergeDecision = "BLOCK";
	} else if (riskScore >= policy.warnThreshold) {
		mergeDecision = "WARN";
	}

	const mitigationChecklist: string[] = [];
	for (const v of contractViolations) {
		mitigationChecklist.push(`[ADR-${v.adrPageId}] ${v.remediation}`);
	}
	for (const team of crossTeamBlast) {
		mitigationChecklist.push(
			`Request review from ${team.teamName} (${team.leadHandle}, on-call: ${team.onCallLoad}) for impacted nodes: ${team.impactedNodeIds.join(", ")}.`,
		);
	}
	if (verificationGapScore >= 4) {
		mitigationChecklist.push(
			"Add regression/contract tests matching the modified production files before merge.",
		);
	}
	if (touchedCyclesCount > 0) {
		mitigationChecklist.push(
			`Break or verify cyclic dependency amplification across ${touchedCyclesCount} SCC loop(s).`,
		);
	}
	if (mitigationChecklist.length === 0) {
		mitigationChecklist.push(
			"No breaking contracts or cross-team ADR drift detected. Safe to merge once standard CI passes.",
		);
	}

	const rovoExecutiveSummary = [
		`PR #${input.prId} ("${input.prTitle}") scored ${riskScore}/100 [${severity}] -> Merge Gate: ${mergeDecision}.`,
		`Impacted ${propagation.directImpactedNodes.length} direct node(s) and ${propagation.transitiveImpactedNodes.length} transitive downstream node(s) across ${crossTeamBlast.length} external team(s).`,
		contractViolations.length > 0
			? `Detected ${contractViolations.length} Confluence ADR violation(s): ${contractViolations.map((v) => v.adrTitle).join("; ")}.`
			: "Zero Confluence ADR invariant violations.",
	].join(" ");

	return {
		prId: String(input.prId),
		prTitle: input.prTitle,
		dataSource: input.dataSource || "live-atlassian",
		analyzedAtIso: new Date().toISOString(),
		riskScore,
		rawScore,
		severity,
		mergeDecision,
		hardInvariantViolated,
		scoreBreakdown,
		directImpactedNodes: propagation.directImpactedNodes,
		transitiveImpactedNodes: propagation.transitiveImpactedNodes,
		cyclesDetected: propagation.cyclesDetected,
		contractViolations,
		crossTeamBlast,
		fileChanges,
		jiraIssues: input.jiraIssues,
		mitigationChecklist,
		rovoExecutiveSummary,
	};
}
