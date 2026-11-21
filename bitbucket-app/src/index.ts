import api, { fetch, route } from "@forge/api";
import { kvs } from "@forge/kvs";
import Resolver from "@forge/resolver";
import { analyzeContextGraph } from "./engine/riskScorer.ts";
import {
	WORKSPACE_ADRS,
	WORKSPACE_EDGES,
	WORKSPACE_NODES,
	WORKSPACE_TEAMS,
	getDemoScenarioById,
} from "./engine/sampleWorkspace.ts";
import type { BlastRadiusReport } from "./engine/types.ts";

interface BitbucketMergeCheckEvent {
	workspace: { uuid: string };
	repository: { uuid: string };
	pullrequest: {
		id: number;
		title?: string;
		source?: { branch?: { name?: string } };
		destination?: { branch?: { name?: string } };
	};
}

interface MergeCheckResponse {
	success: boolean;
	message: string;
}

const KVS_PR_PREFIX = "bb_pr_report:";
const KVS_SITE_WEBTRIGGER_KEY = "linked_jira_site_webtrigger_url";

async function fetchPullRequestRawDiff(
	workspaceUuid: string,
	repoUuid: string,
	prId: number,
): Promise<{
	title: string;
	sourceBranch: string;
	targetBranch: string;
	rawDiff: string;
}> {
	const prResp = await api
		.asApp()
		.requestBitbucket(
			route`/2.0/repositories/${workspaceUuid}/${repoUuid}/pullrequests/${prId}`,
		);

	if (!prResp.ok) {
		throw new Error(`Bitbucket PR fetch failed: ${prResp.status}`);
	}
	const prMeta = (await prResp.json()) as {
		title?: string;
		source?: { branch?: { name?: string } };
		destination?: { branch?: { name?: string } };
	};

	const diffResp = await api
		.asApp()
		.requestBitbucket(
			route`/2.0/repositories/${workspaceUuid}/${repoUuid}/pullrequests/${prId}/diff`,
		);

	if (!diffResp.ok) {
		throw new Error(`Bitbucket PR diff fetch failed: ${diffResp.status}`);
	}
	const rawDiff = await diffResp.text();

	return {
		title: prMeta.title || `PR #${prId}`,
		sourceBranch: prMeta.source?.branch?.name || "feature",
		targetBranch: prMeta.destination?.branch?.name || "main",
		rawDiff,
	};
}

async function forwardToSiteWebTriggerIfConfigured(
	prId: number,
	title: string,
	sourceBranch: string,
	targetBranch: string,
	rawDiff: string,
): Promise<BlastRadiusReport | null> {
	const webtriggerUrl = (await kvs.get(KVS_SITE_WEBTRIGGER_KEY)) as
		| string
		| undefined;
	if (!webtriggerUrl || !webtriggerUrl.startsWith("https://")) {
		return null;
	}

	const resp = await fetch(webtriggerUrl, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			prId,
			prTitle: title,
			sourceBranch,
			targetBranch,
			rawDiff,
		}),
	});

	if (!resp.ok) {
		return null;
	}
	const data = (await resp.json()) as {
		ok?: boolean;
		report?: BlastRadiusReport;
	};
	return data.ok && data.report ? data.report : null;
}

export async function runMergeCheck(
	event: BitbucketMergeCheckEvent,
): Promise<MergeCheckResponse> {
	const workspaceUuid = event.workspace.uuid;
	const repoUuid = event.repository.uuid;
	const prId = event.pullrequest.id;

	const prDetails = await fetchPullRequestRawDiff(
		workspaceUuid,
		repoUuid,
		prId,
	);

	let report = await forwardToSiteWebTriggerIfConfigured(
		prId,
		prDetails.title,
		prDetails.sourceBranch,
		prDetails.targetBranch,
		prDetails.rawDiff,
	);

	if (!report) {
		report = analyzeContextGraph({
			prId,
			prTitle: prDetails.title,
			sourceBranch: prDetails.sourceBranch,
			targetBranch: prDetails.targetBranch,
			authorTeamId: "team-billing",
			rawDiff: prDetails.rawDiff,
			nodes: WORKSPACE_NODES,
			edges: WORKSPACE_EDGES,
			jiraIssues: [],
			adrs: WORKSPACE_ADRS,
			teams: WORKSPACE_TEAMS,
			dataSource: "live-atlassian",
		});
	}

	await kvs.set(`${KVS_PR_PREFIX}${workspaceUuid}:${repoUuid}:${prId}`, report);

	if (report.mergeDecision === "BLOCK") {
		return {
			success: false,
			message: `ContextGraph Guard BLOCKED (${report.riskScore}/100): ${report.rovoExecutiveSummary}`,
		};
	}

	return {
		success: true,
		message: `ContextGraph Guard ${report.mergeDecision} (${report.riskScore}/100): ${report.directImpactedNodes.length} direct, ${report.transitiveImpactedNodes.length} transitive nodes.`,
	};
}

const resolver = new Resolver();

resolver.define("getPrBlastReport", async (req) => {
	const ext = (req.context?.extension || {}) as {
		workspace?: { uuid?: string };
		repository?: { uuid?: string };
		pullRequest?: { id?: number };
	};

	const ws = ext.workspace?.uuid;
	const repo = ext.repository?.uuid;
	const prId = ext.pullRequest?.id;

	if (ws && repo && prId) {
		const stored = (await kvs.get(`${KVS_PR_PREFIX}${ws}:${repo}:${prId}`)) as
			| BlastRadiusReport
			| undefined;
		if (stored) {
			return stored;
		}
	}

	return analyzeContextGraph(
		getDemoScenarioById("critical-schema-and-sdk-break").input,
	);
});

resolver.define("saveSiteBridgeUrl", async (req) => {
	const url = String(
		(req.payload as { webtriggerUrl?: string })?.webtriggerUrl || "",
	).trim();
	if (!url.startsWith("https://")) {
		return { saved: false, error: "URL must use HTTPS" };
	}
	await kvs.set(KVS_SITE_WEBTRIGGER_KEY, url);
	return { saved: true };
});

export const handler = resolver.getDefinitions();
