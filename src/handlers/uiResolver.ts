import Resolver from "@forge/resolver";
import { analyzeContextGraph } from "../engine/riskScorer";
import {
	DEMO_SCENARIOS,
	WORKSPACE_ADRS,
	WORKSPACE_NODES,
	getDemoScenarioById,
} from "../engine/sampleWorkspace";
import type { BlastRadiusReport } from "../engine/types";
import {
	buildLiveAtlassianSnapshot,
	clearBlastReportFromKvs,
	fetchConfluenceAdrPages,
	loadBlastReportFromKvs,
	loadRecentBlastReports,
	saveBlastReportToKvs,
} from "../services/atlassianClient";

interface ResolverRequest {
	payload?: {
		scenarioId?: string;
		customDiff?: string;
		issueKey?: string;
		pageId?: string;
		refreshLive?: boolean;
	};
	context?: {
		extension?: {
			issue?: { key?: string };
			issueKey?: string;
			content?: { id?: string };
		};
	};
}

const resolver = new Resolver();

export async function resolveIssueBlastPanel(req: ResolverRequest): Promise<{
	issueKey: string;
	report: BlastRadiusReport;
	scenarios: Array<{ id: string; label: string; tagline: string }>;
}> {
	const issueKey =
		req.payload?.issueKey ||
		req.context?.extension?.issue?.key ||
		req.context?.extension?.issueKey ||
		"PAY-412";

	const scenarios = DEMO_SCENARIOS.map((s) => ({
		id: s.id,
		label: s.label,
		tagline: s.tagline,
	}));

	if (req.payload?.scenarioId || req.payload?.customDiff) {
		const scenario = getDemoScenarioById(req.payload?.scenarioId);
		const report = analyzeContextGraph({
			...scenario.input,
			rawDiff: req.payload?.customDiff || scenario.input.rawDiff,
			dataSource: "demo-fixture",
		});
		try {
			await saveBlastReportToKvs(issueKey, report);
		} catch {
			// KVS may not be initialized in unit/simulator contexts
		}
		return { issueKey, report, scenarios };
	}

	try {
		if (req.payload?.refreshLive) {
			await clearBlastReportFromKvs(issueKey);
		} else {
			const stored = await loadBlastReportFromKvs(issueKey);
			if (stored) {
				return { issueKey, report: stored, scenarios };
			}
		}
		const snapshot = await buildLiveAtlassianSnapshot(issueKey);
		if (snapshot.jiraIssues.length > 0) {
			const fallback = getDemoScenarioById("critical-schema-and-sdk-break");
			const report = analyzeContextGraph({
				...fallback.input,
				prTitle: `[${issueKey}] ${snapshot.jiraIssues[0].summary}`,
				jiraIssues: snapshot.jiraIssues,
				adrs: snapshot.adrs,
				teams: snapshot.teams,
				dataSource: "live-atlassian",
			});
			return { issueKey, report, scenarios };
		}
	} catch {
		// Fall through cleanly to explicit demo-fixture mode
	}

	const defaultScenario = getDemoScenarioById("critical-schema-and-sdk-break");
	const report = analyzeContextGraph({
		...defaultScenario.input,
		dataSource: "demo-fixture",
	});
	return { issueKey, report, scenarios };
}

export async function resolveConfluenceAdrByline(req: ResolverRequest) {
	const contentId =
		req.payload?.pageId || req.context?.extension?.content?.id || "1049201";
	let liveAdrs = WORKSPACE_ADRS;
	try {
		const fetched = await fetchConfluenceAdrPages();
		if (fetched.length > 0) {
			liveAdrs = fetched;
		}
	} catch {
		liveAdrs = WORKSPACE_ADRS;
	}
	const matchedAdr =
		liveAdrs.find((a) => a.pageId === String(contentId)) ||
		WORKSPACE_ADRS.find((a) => a.pageId === String(contentId)) ||
		liveAdrs[0] ||
		WORKSPACE_ADRS[0];

	let recentReports: BlastRadiusReport[] = [];
	try {
		recentReports = await loadRecentBlastReports();
	} catch {
		recentReports = [];
	}

	if (recentReports.length === 0) {
		recentReports = [
			analyzeContextGraph(
				getDemoScenarioById("critical-schema-and-sdk-break").input,
			),
		];
	}

	const activeViolations = recentReports.flatMap((rep) =>
		rep.contractViolations
			.filter(
				(v) =>
					v.adrPageId === matchedAdr.pageId ||
					matchedAdr.boundNodeIds.includes(v.nodeId),
			)
			.map((v) => ({
				prId: rep.prId,
				prTitle: rep.prTitle,
				riskScore: rep.riskScore,
				mergeDecision: rep.mergeDecision,
				reason: v.reason,
			})),
	);

	const boundNodes = WORKSPACE_NODES.filter((n) =>
		matchedAdr.boundNodeIds.includes(n.id),
	);

	return {
		adr: matchedAdr,
		boundNodes,
		activeViolations,
		governanceStatus:
			activeViolations.length > 0 ? "DRIFT_DETECTED" : "COMPLIANT",
	};
}

resolver.define("getIssueBlastRadius", resolveIssueBlastPanel);
resolver.define("getConfluenceAdrStatus", resolveConfluenceAdrByline);

export const handler = resolver.getDefinitions();
