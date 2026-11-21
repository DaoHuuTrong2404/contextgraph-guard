import { propagateBlastRadius } from "../engine/graphAnalyzer.ts";
import { analyzeContextGraph } from "../engine/riskScorer.ts";
import {
	WORKSPACE_ADRS,
	WORKSPACE_EDGES,
	WORKSPACE_NODES,
	WORKSPACE_TEAMS,
	getDemoScenarioById,
} from "../engine/sampleWorkspace.ts";
import type {
	AnalysisInput,
	BlastRadiusReport,
	FileChange,
} from "../engine/types.ts";
import {
	buildLiveAtlassianSnapshot,
	loadBlastReportFromKvs,
	saveBlastReportToKvs,
} from "../services/atlassianClient.ts";

interface ForgeActionContext {
	accountId?: string;
	jira?: { issueKey?: string };
	confluence?: { contentId?: string };
}

interface AnalyzeBlastPayload {
	issueKey?: string;
	rawDiff?: string;
	demoScenarioId?: string;
	context?: ForgeActionContext;
}

interface QueryAdrPayload {
	nodeOrComponent: string;
	spaceKey?: string;
	context?: ForgeActionContext;
}

interface TraceTeamworkPayload {
	targetNodeId: string;
	authorTeamId?: string;
	context?: ForgeActionContext;
}

interface MigrationPlanPayload {
	issueKey: string;
	demoScenarioId?: string;
	context?: ForgeActionContext;
}

export async function analyzePrBlastRadius(
	payload: AnalyzeBlastPayload,
): Promise<BlastRadiusReport> {
	const issueKey = (payload.issueKey || payload.context?.jira?.issueKey || "")
		.trim()
		.toUpperCase();

	if (payload.demoScenarioId) {
		const scenario = getDemoScenarioById(payload.demoScenarioId);
		const report = analyzeContextGraph({
			...scenario.input,
			rawDiff: payload.rawDiff || scenario.input.rawDiff,
			dataSource: "demo-fixture",
		});
		if (issueKey) {
			await saveBlastReportToKvs(issueKey, report);
		}
		return report;
	}

	if (issueKey && !payload.rawDiff) {
		const cached = await loadBlastReportFromKvs(issueKey);
		if (cached) {
			return cached;
		}
	}

	let snapshot;
	try {
		snapshot = await buildLiveAtlassianSnapshot(issueKey || undefined);
	} catch {
		const fallback = getDemoScenarioById("critical-schema-and-sdk-break");
		return analyzeContextGraph({
			...fallback.input,
			rawDiff: payload.rawDiff || fallback.input.rawDiff,
			dataSource: "demo-fixture",
		});
	}

	const scenarioFallback = getDemoScenarioById("critical-schema-and-sdk-break");
	const analysisInput: AnalysisInput = {
		prId: issueKey ? `PR-${issueKey}` : "PR-LIVE",
		prTitle:
			snapshot.jiraIssues[0]?.summary ||
			(issueKey
				? `Pull Request linked to ${issueKey}`
				: "ContextGraph Guard PR Analysis"),
		sourceBranch: issueKey
			? `feat/${issueKey.toLowerCase()}`
			: "feat/context-check",
		targetBranch: "main",
		authorTeamId: "team-billing",
		rawDiff: payload.rawDiff || scenarioFallback.input.rawDiff,
		nodes: snapshot.nodes,
		edges: snapshot.edges,
		jiraIssues:
			snapshot.jiraIssues.length > 0
				? snapshot.jiraIssues
				: scenarioFallback.input.jiraIssues,
		adrs: snapshot.adrs,
		teams: snapshot.teams,
		dataSource: payload.rawDiff ? "live-atlassian" : "demo-fixture",
	};

	const report = analyzeContextGraph(analysisInput);
	if (issueKey) {
		await saveBlastReportToKvs(issueKey, report);
	}
	return report;
}

export async function queryAdrConstraints(payload: QueryAdrPayload) {
	const query = (payload.nodeOrComponent || "").trim().toLowerCase();
	const spaceFilter = payload.spaceKey?.trim().toUpperCase();

	let adrs = WORKSPACE_ADRS;
	try {
		const snapshot = await buildLiveAtlassianSnapshot();
		if (snapshot.adrs.length > 0) {
			adrs = snapshot.adrs;
		}
	} catch {
		adrs = WORKSPACE_ADRS;
	}

	const matching = adrs.filter((adr) => {
		const spaceMatch =
			!spaceFilter || adr.spaceKey.toUpperCase() === spaceFilter;
		const nodeMatch =
			!query ||
			adr.boundNodeIds.some((id) => id.toLowerCase().includes(query)) ||
			adr.title.toLowerCase().includes(query) ||
			adr.summary.toLowerCase().includes(query);
		return spaceMatch && nodeMatch;
	});

	return {
		queriedNode: payload.nodeOrComponent,
		spaceKey: spaceFilter || "ALL",
		totalMatched: matching.length,
		constraints: matching.map((a) => ({
			pageId: a.pageId,
			title: a.title,
			spaceKey: a.spaceKey,
			status: a.status,
			ruleCode: a.ruleCode,
			hardBlock: a.hardBlock,
			boundNodeIds: a.boundNodeIds,
			summary: a.summary,
		})),
	};
}

export async function traceTeamworkBlast(payload: TraceTeamworkPayload) {
	const targetNodeId = (payload.targetNodeId || "billing-v1-contract").trim();
	const matchedNode = WORKSPACE_NODES.find((n) => n.id === targetNodeId);
	const authorTeamId =
		payload.authorTeamId || matchedNode?.ownerTeamId || "team-billing";

	const syntheticChange: FileChange = {
		path:
			matchedNode?.filePatterns?.[0]?.replace("/**", "/index.ts") ||
			"packages/billing-sdk/index.ts",
		isTestFile: false,
		linesAdded: 24,
		linesDeleted: 18,
		removedExports: ["legacyExport"],
		modifiedSignatures: [],
		schemaBreakingChanges: [],
		addedTestAssertions: 0,
		touchedSymbols: ["legacyExport"],
	};

	const propagation = propagateBlastRadius(WORKSPACE_NODES, WORKSPACE_EDGES, [
		syntheticChange,
	]);
	const teamMap = new Map(WORKSPACE_TEAMS.map((t) => [t.teamId, t]));

	const impactedNodes = [
		...propagation.directImpactedNodes,
		...propagation.transitiveImpactedNodes,
	];

	const externalTeamsMap = new Map<
		string,
		{
			teamName: string;
			leadHandle: string;
			onCallLoad: string;
			nodes: string[];
		}
	>();

	for (const node of impactedNodes) {
		if (!node.ownerTeamId || node.ownerTeamId === authorTeamId) {
			continue;
		}
		const team = teamMap.get(node.ownerTeamId);
		const existing = externalTeamsMap.get(node.ownerTeamId) || {
			teamName: team?.teamName || node.ownerTeamId,
			leadHandle: team?.leadHandle || "@team-lead",
			onCallLoad: team?.onCallLoad || "NORMAL",
			nodes: [],
		};
		existing.nodes.push(node.nodeId);
		externalTeamsMap.set(node.ownerTeamId, existing);
	}

	return {
		sourceNode: targetNodeId,
		authorTeamId,
		totalImpactedNodes: impactedNodes.length,
		cyclesDetected: propagation.cyclesDetected,
		impactedNodes,
		externalTeamsToNotify: Array.from(externalTeamsMap.entries()).map(
			([teamId, info]) => ({
				teamId,
				...info,
			}),
		),
	};
}

export async function generateMigrationGatePlan(payload: MigrationPlanPayload) {
	const report = await analyzePrBlastRadius({
		issueKey: payload.issueKey,
		demoScenarioId: payload.demoScenarioId || "critical-schema-and-sdk-break",
		context: payload.context,
	});

	const expandContractStages = [
		{
			phase: "Phase 1 — Expand & Compatibility Shim",
			required:
				report.contractViolations.length > 0 ||
				report.scoreBreakdown.apiContractBreakingScore > 0,
			actions: [
				"Restore removed public exports as @deprecated forwarding wrappers.",
				"Add new columns as NULLABLE or with explicit DEFAULT before writing dual-path.",
			],
		},
		{
			phase: "Phase 2 — Cross-Team Sign-off & Test Parity",
			required:
				report.crossTeamBlast.length > 0 ||
				report.scoreBreakdown.verificationGapScore > 0,
			actions: report.mitigationChecklist,
		},
		{
			phase: "Phase 3 — Controlled Contract Cutover",
			required: report.mergeDecision === "BLOCK",
			actions: [
				`Attach Jira RFC ticket with label 'migration-approved' to ${payload.issueKey || "target issue"}.`,
				"Verify downstream telemetry shows 0 calls to deprecated symbol/column for 7 days, then drop.",
			],
		},
	];

	return {
		issueKey: payload.issueKey,
		currentRiskScore: report.riskScore,
		currentDecision: report.mergeDecision,
		targetDecisionAfterPlan: "PASS",
		expandContractStages,
	};
}
