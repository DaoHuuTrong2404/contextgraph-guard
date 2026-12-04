import api, { route } from "@forge/api";
import { kvs } from "@forge/kvs";
import type {
	BlastRadiusReport,
	ConfluenceAdrConstraint,
	GraphEdge,
	GraphNode,
	JiraContextIssue,
	TeamworkOwnerNode,
} from "../engine/types";
import {
	WORKSPACE_ADRS,
	WORKSPACE_EDGES,
	WORKSPACE_NODES,
	WORKSPACE_TEAMS,
} from "../engine/sampleWorkspace";

export interface SiteContextSnapshot {
	jiraIssues: JiraContextIssue[];
	adrs: ConfluenceAdrConstraint[];
	nodes: GraphNode[];
	edges: GraphEdge[];
	teams: TeamworkOwnerNode[];
	teamworkGraphQueriesExecuted: number;
}

const TEAMWORK_GRAPH_CONTEXT_QUERY = `
  query ContextGraphIssueTraversal($issueKey: String!) {
    graphStore {
      cypherQuery(
        query: "MATCH (i:JiraIssue {key: $issueKey})-[:RELATES_TO|TRACKS|OWNED_BY*1..3]-(n) RETURN n"
        params: { issueKey: $issueKey }
      ) {
        edges {
          node {
            id
            data
          }
        }
      }
    }
  }
`;

const KVS_REPORT_PREFIX = "blast_report_issue:";
const KVS_RECENT_INDEX = "blast_report_recent_keys";

function mapPriority(rawName?: string): JiraContextIssue["priority"] {
	const normalized = (rawName || "Medium").trim();
	if (
		normalized === "Lowest" ||
		normalized === "Low" ||
		normalized === "Medium" ||
		normalized === "High" ||
		normalized === "Highest" ||
		normalized === "Critical"
	) {
		return normalized;
	}
	return "Medium";
}

export async function fetchJiraIssueContext(
	issueKey: string,
): Promise<JiraContextIssue | null> {
	if (!issueKey || !/^[A-Z][A-Z0-9_]+-\d+$/i.test(issueKey.trim())) {
		return null;
	}
	const cleanKey = issueKey.trim().toUpperCase();
	let response;
	try {
		response = await api
			.asUser()
			.requestJira(
				route`/rest/api/3/issue/${cleanKey}?fields=summary,issuetype,priority,status,labels,components,issuelinks,description`,
			);
		if (!response.ok) {
			response = await api
				.asApp()
				.requestJira(
					route`/rest/api/3/issue/${cleanKey}?fields=summary,issuetype,priority,status,labels,components,issuelinks,description`,
				);
		}
	} catch {
		response = await api
			.asApp()
			.requestJira(
				route`/rest/api/3/issue/${cleanKey}?fields=summary,issuetype,priority,status,labels,components,issuelinks,description`,
			);
	}

	if (!response.ok) {
		throw new Error(`Jira API ${response.status} for ${cleanKey}`);
	}

	const data = (await response.json()) as {
		key: string;
		id?: string;
		fields?: {
			summary?: string;
			issuetype?: { name?: string };
			priority?: { name?: string };
			status?: { name?: string };
			labels?: string[];
			description?: unknown;
			components?: Array<{ name: string }>;
			issuelinks?: Array<{
				type?: { name?: string; outward?: string };
				outwardIssue?: {
					key: string;
					fields?: { issuetype?: { name?: string } };
				};
				inwardIssue?: {
					key: string;
					fields?: { issuetype?: { name?: string } };
				};
			}>;
		};
	};

	const fields = data.fields || {};
	const links = fields.issuelinks || [];
	const blockedIssueKeys: string[] = [];
	let activeIncidentLinks = 0;

	for (const link of links) {
		const typeName = (link.type?.name || "").toLowerCase();
		if (link.outwardIssue?.key && typeName.includes("block")) {
			blockedIssueKeys.push(link.outwardIssue.key);
		}
		const linkedType = (
			link.outwardIssue?.fields?.issuetype?.name ||
			link.inwardIssue?.fields?.issuetype?.name ||
			""
		).toLowerCase();
		if (linkedType.includes("incident") || linkedType.includes("problem")) {
			activeIncidentLinks += 1;
		}
	}

	const descText = JSON.stringify(fields.description || "");
	const hasAcceptanceCriteria =
		/acceptance\s*criteria|given\s+.*\s+when\s+.*\s+then/i.test(descText);

	return {
		key: data.key || cleanKey,
		summary: fields.summary || cleanKey,
		issueType: fields.issuetype?.name || "Task",
		priority: mapPriority(fields.priority?.name),
		status: fields.status?.name || "Open",
		labels: fields.labels || [],
		hasAcceptanceCriteria,
		blockedIssueKeys,
		activeIncidentLinks,
		components: (fields.components || []).map((c) => c.name),
		ari: data.id ? `ari:cloud:jira::issue/${data.id}` : undefined,
	};
}

export async function fetchConfluenceAdrPages(
	spaceKey?: string,
): Promise<ConfluenceAdrConstraint[]> {
	const cql = spaceKey
		? `type=page AND space="${spaceKey}" AND title ~ "ADR"`
		: `type=page AND title ~ "ADR"`;
	let response;
	try {
		response = await api
			.asUser()
			.requestConfluence(
				route`/wiki/rest/api/content/search?cql=${cql}&limit=20&expand=space,body.storage`,
			);
		if (!response.ok) {
			response = await api
				.asApp()
				.requestConfluence(
					route`/wiki/rest/api/content/search?cql=${cql}&limit=20&expand=space,body.storage`,
				);
		}
	} catch {
		response = await api
			.asApp()
			.requestConfluence(
				route`/wiki/rest/api/content/search?cql=${cql}&limit=20&expand=space,body.storage`,
			);
	}

	if (!response.ok) {
		throw new Error(`Confluence CQL search failed: ${response.status}`);
	}

	const json = (await response.json()) as {
		results?: Array<{
			id: string;
			title: string;
			space?: { key?: string };
			body?: { storage?: { value?: string } };
			_links?: { webui?: string };
		}>;
	};

	const results = json.results || [];
	if (results.length === 0) {
		return [];
	}

	return results.map((page) => {
		const body = page.body?.storage?.value || "";
		const lower = `${page.title} ${body}`.toLowerCase();
		let ruleCode: ConfluenceAdrConstraint["ruleCode"] =
			"MULTI_TEAM_SIGNOFF_REQUIRED";
		let hardBlock = false;
		const boundNodeIds: string[] = [];

		if (
			lower.includes("schema") ||
			lower.includes("ledger") ||
			lower.includes("migration")
		) {
			ruleCode = "NO_BREAKING_SCHEMA_WITHOUT_MIGRATION";
			hardBlock = true;
			boundNodeIds.push("ledger-schema", "billing-core");
		} else if (
			lower.includes("export") ||
			lower.includes("sdk") ||
			lower.includes("v1")
		) {
			ruleCode = "FORBIDDEN_PUBLIC_EXPORT_REMOVAL";
			hardBlock = true;
			boundNodeIds.push("billing-v1-contract");
		} else if (lower.includes("idempoten")) {
			ruleCode = "IDEMPOTENCY_GUARD_REQUIRED";
			boundNodeIds.push("idempotency-guard", "checkout-api");
		} else {
			boundNodeIds.push("billing-v1-contract", "checkout-api");
		}

		return {
			pageId: page.id,
			title: page.title,
			spaceKey: page.space?.key || spaceKey || "ARCH",
			status: lower.includes("deprecated") ? "DEPRECATED" : "ACCEPTED",
			ruleCode,
			hardBlock,
			boundNodeIds,
			summary:
				body
					.replace(/<[^>]+>/g, " ")
					.replace(/\s+/g, " ")
					.trim()
					.slice(0, 220) || page.title,
			url: page._links?.webui,
		};
	});
}

export async function queryTeamworkGraphContext(
	issueKey: string,
): Promise<{ teams: TeamworkOwnerNode[]; queriesExecuted: number }> {
	try {
		let response;
		try {
			response = await api.asUser().requestGraph(TEAMWORK_GRAPH_CONTEXT_QUERY, {
				issueKey,
			});
		} catch {
			response = await api.asApp().requestGraph(TEAMWORK_GRAPH_CONTEXT_QUERY, {
				issueKey,
			});
		}
		if (!response.ok) {
			return { teams: WORKSPACE_TEAMS, queriesExecuted: 1 };
		}
		const payload = (await response.json()) as {
			data?: {
				graphStore?: {
					cypherQuery?: {
						edges?: Array<{
							node?: { id?: string; data?: Record<string, string> };
						}>;
					};
				};
			};
		};

		const edges = payload.data?.graphStore?.cypherQuery?.edges || [];
		const discoveredTeams: TeamworkOwnerNode[] = [];
		for (const item of edges) {
			const id = item.node?.id;
			const name = item.node?.data?.displayName || item.node?.data?.name;
			if (id && name && id.includes("team")) {
				discoveredTeams.push({
					teamId: id,
					teamName: name,
					leadHandle: item.node?.data?.leadHandle || "@team-lead",
					onCallLoad: "NORMAL",
				});
			}
		}

		return {
			teams: discoveredTeams.length > 0 ? discoveredTeams : WORKSPACE_TEAMS,
			queriesExecuted: 1,
		};
	} catch {
		return { teams: WORKSPACE_TEAMS, queriesExecuted: 1 };
	}
}

export async function buildLiveAtlassianSnapshot(
	issueKey?: string,
): Promise<SiteContextSnapshot> {
	const jiraIssues: JiraContextIssue[] = [];
	let adrs: ConfluenceAdrConstraint[] = [];
	let teams: TeamworkOwnerNode[] = WORKSPACE_TEAMS;
	let teamworkGraphQueriesExecuted = 0;

	if (issueKey) {
		const issue = await fetchJiraIssueContext(issueKey);
		if (issue) {
			jiraIssues.push(issue);
		}
		const twg = await queryTeamworkGraphContext(issueKey);
		teams = twg.teams;
		teamworkGraphQueriesExecuted = twg.queriesExecuted;
	}

	try {
		adrs = await fetchConfluenceAdrPages();
	} catch {
		adrs = [];
	}

	if (adrs.length === 0) {
		adrs = WORKSPACE_ADRS;
	}

	return {
		jiraIssues,
		adrs,
		nodes: WORKSPACE_NODES,
		edges: WORKSPACE_EDGES,
		teams,
		teamworkGraphQueriesExecuted,
	};
}

export async function saveBlastReportToKvs(
	issueKey: string,
	report: BlastRadiusReport,
): Promise<void> {
	const cleanKey = issueKey.trim().toUpperCase();
	await kvs.set(`${KVS_REPORT_PREFIX}${cleanKey}`, report);

	const existing =
		((await kvs.get(KVS_RECENT_INDEX)) as string[] | undefined) || [];
	const next = [cleanKey, ...existing.filter((k) => k !== cleanKey)].slice(
		0,
		25,
	);
	await kvs.set(KVS_RECENT_INDEX, next);
}

export async function loadBlastReportFromKvs(
	issueKey: string,
): Promise<BlastRadiusReport | null> {
	const cleanKey = issueKey.trim().toUpperCase();
	const stored = (await kvs.get(`${KVS_REPORT_PREFIX}${cleanKey}`)) as
		| BlastRadiusReport
		| undefined;
	return stored || null;
}

export async function clearBlastReportFromKvs(issueKey: string): Promise<void> {
	const cleanKey = issueKey.trim().toUpperCase();
	await kvs.delete(`${KVS_REPORT_PREFIX}${cleanKey}`);
}

export async function loadRecentBlastReports(): Promise<BlastRadiusReport[]> {
	const keys =
		((await kvs.get(KVS_RECENT_INDEX)) as string[] | undefined) || [];
	const reports: BlastRadiusReport[] = [];
	for (const key of keys.slice(0, 10)) {
		const report = await loadBlastReportFromKvs(key);
		if (report) {
			reports.push(report);
		}
	}
	return reports;
}
