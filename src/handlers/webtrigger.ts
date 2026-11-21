import { analyzeContextGraph } from "../engine/riskScorer.ts";
import {
	WORKSPACE_ADRS,
	WORKSPACE_EDGES,
	WORKSPACE_NODES,
	WORKSPACE_TEAMS,
} from "../engine/sampleWorkspace.ts";
import type { AnalysisInput } from "../engine/types.ts";
import {
	buildLiveAtlassianSnapshot,
	saveBlastReportToKvs,
} from "../services/atlassianClient.ts";

interface WebTriggerEvent {
	method?: string;
	body?: string;
	headers?: Record<string, string[]>;
}

interface BitbucketBridgePayload {
	prId: string | number;
	prTitle: string;
	sourceBranch?: string;
	targetBranch?: string;
	authorTeamId?: string;
	rawDiff: string;
	issueKeys?: string[];
}

const JIRA_KEY_REGEX = /\b([A-Z][A-Z0-9_]+-\d+)\b/g;

export function extractJiraKeysFromPr(
	prTitle: string,
	sourceBranch = "",
): string[] {
	const combined = `${prTitle} ${sourceBranch.toUpperCase()}`;
	const found = new Set<string>();
	let match: RegExpExecArray | null;
	while ((match = JIRA_KEY_REGEX.exec(combined)) !== null) {
		found.add(match[1]);
	}
	return Array.from(found);
}

export async function run(event: WebTriggerEvent) {
	try {
		if (!event.body) {
			return {
				statusCode: 400,
				headers: { "Content-Type": ["application/json"] },
				body: JSON.stringify({ error: "Missing request body" }),
			};
		}

		const payload = JSON.parse(event.body) as BitbucketBridgePayload;
		if (!payload.prId || !payload.rawDiff) {
			return {
				statusCode: 400,
				headers: { "Content-Type": ["application/json"] },
				body: JSON.stringify({ error: "prId and rawDiff are required" }),
			};
		}

		const issueKeys =
			payload.issueKeys && payload.issueKeys.length > 0
				? payload.issueKeys
				: extractJiraKeysFromPr(
						payload.prTitle || "",
						payload.sourceBranch || "",
					);

		const primaryKey = issueKeys[0];
		let snapshot;
		try {
			snapshot = await buildLiveAtlassianSnapshot(primaryKey);
		} catch {
			snapshot = {
				jiraIssues: [],
				adrs: WORKSPACE_ADRS,
				nodes: WORKSPACE_NODES,
				edges: WORKSPACE_EDGES,
				teams: WORKSPACE_TEAMS,
				teamworkGraphQueriesExecuted: 0,
			};
		}

		const analysisInput: AnalysisInput = {
			prId: payload.prId,
			prTitle: payload.prTitle || `PR #${payload.prId}`,
			sourceBranch: payload.sourceBranch || "feature/unknown",
			targetBranch: payload.targetBranch || "main",
			authorTeamId: payload.authorTeamId || "team-billing",
			rawDiff: payload.rawDiff,
			nodes: snapshot.nodes,
			edges: snapshot.edges,
			jiraIssues: snapshot.jiraIssues,
			adrs: snapshot.adrs,
			teams: snapshot.teams,
			dataSource: "live-atlassian",
		};

		const report = analyzeContextGraph(analysisInput);

		for (const key of issueKeys) {
			try {
				await saveBlastReportToKvs(key, report);
			} catch {
				// Ignore KVS error if running outside Forge site storage context
			}
		}

		return {
			statusCode: 200,
			headers: { "Content-Type": ["application/json"] },
			body: JSON.stringify({
				ok: true,
				linkedIssueKeys: issueKeys,
				report,
			}),
		};
	} catch (error) {
		return {
			statusCode: 500,
			headers: { "Content-Type": ["application/json"] },
			body: JSON.stringify({
				ok: false,
				error: error instanceof Error ? error.message : "Internal error",
			}),
		};
	}
}
