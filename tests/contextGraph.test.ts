import test from "node:test";
import assert from "node:assert/strict";
import {
	computeFileBaseSeverity,
	isTestFilePath,
	parseUnifiedDiff,
} from "../src/engine/diffParser.ts";
import {
	buildRuntimeImpactEdges,
	DEFAULT_GATE_POLICY,
	detectStronglyConnectedCycles,
	matchFileToNodes,
	propagateBlastRadius,
} from "../src/engine/graphAnalyzer.ts";
import { analyzeContextGraph } from "../src/engine/riskScorer.ts";
import {
	DEMO_SCENARIOS,
	WORKSPACE_ADRS,
	WORKSPACE_EDGES,
	WORKSPACE_NODES,
	WORKSPACE_TEAMS,
	getDemoScenarioById,
} from "../src/engine/sampleWorkspace.ts";
import {
	analyzePrBlastRadius,
	generateMigrationGatePlan,
	queryAdrConstraints,
	traceTeamworkBlast,
} from "../src/handlers/rovoActions.ts";
import {
	resolveConfluenceAdrByline,
	resolveIssueBlastPanel,
} from "../src/handlers/uiResolver.ts";
import {
	extractJiraKeysFromPr,
	run as runWebtrigger,
} from "../src/handlers/webtrigger.ts";
import { runMergeCheck } from "../bitbucket-app/src/index.ts";

function getMockState() {
	return (
		globalThis as unknown as {
			__forgeMockState: {
				kvs: Map<string, unknown>;
				jiraResponses: Map<string, unknown>;
				confluenceResponses: unknown[];
				bitbucketDiffs: Map<string, string>;
				teamworkEdges: unknown[];
				calls: unknown[];
			};
		}
	).__forgeMockState;
}

test("isTestFilePath classifies tests vs production files accurately", () => {
	assert.equal(isTestFilePath("services/invoices/footer.test.ts"), true);
	assert.equal(isTestFilePath("tests/tax/calculator.test.ts"), true);
	assert.equal(isTestFilePath("src/__tests__/billing.spec.ts"), true);
	assert.equal(isTestFilePath("services/billing/idempotency.ts"), false);
	assert.equal(isTestFilePath("migrations/20261120_drop_cents.sql"), false);
});

test("parseUnifiedDiff detects removed exports, modified signatures, SQL DDL, and test assertions", () => {
	const critical = getDemoScenarioById("critical-schema-and-sdk-break");
	const changes = parseUnifiedDiff(critical.input.rawDiff || "");
	assert.equal(changes.length, 3);

	const sql = changes.find((c) => c.path.endsWith(".sql"))!;
	assert.equal(sql.isTestFile, false);
	assert.ok(sql.schemaBreakingChanges.some((s) => s.includes("DROP COLUMN")));
	assert.ok(sql.schemaBreakingChanges.some((s) => s.includes("Non-null")));

	const sdk = changes.find((c) => c.path.includes("billing-sdk"))!;
	assert.deepEqual(sdk.removedExports, ["chargeCustomerLegacy"]);
	assert.ok(computeFileBaseSeverity(sdk) >= 0.5);

	const idem = changes.find((c) => c.path.includes("idempotency.ts"))!;
	assert.deepEqual(idem.removedExports, []);
	assert.deepEqual(idem.modifiedSignatures, ["assertIdempotencyKey"]);
});

test("pure test-file PR yields zero production blast severity", () => {
	const diff = `diff --git a/tests/billing/smoke.test.ts b/tests/billing/smoke.test.ts
--- a/tests/billing/smoke.test.ts
+++ b/tests/billing/smoke.test.ts
@@ -1,1 +1,5 @@
+it('checks billing', () => {
+  expect(1 + 1).toBe(2);
+});`;
	const changes = parseUnifiedDiff(diff);
	assert.equal(changes.length, 1);
	assert.equal(changes[0].isTestFile, true);
	assert.equal(changes[0].addedTestAssertions, 2);
	assert.equal(computeFileBaseSeverity(changes[0]), 0);
});

test("graph propagation terminates cleanly on cyclic SCC and reverses depends_on direction", () => {
	const propEdges = buildRuntimeImpactEdges(
		WORKSPACE_EDGES,
		DEFAULT_GATE_POLICY,
	);
	for (const e of propEdges) {
		assert.ok(
			e.hopFactor > 0 && e.hopFactor <= 0.95,
			`Invalid hopFactor ${e.hopFactor}`,
		);
	}
	const cycles = detectStronglyConnectedCycles(
		WORKSPACE_NODES.map((n) => n.id),
		propEdges,
	);
	assert.ok(cycles.length >= 1, "Expected cyclic dependency SCC to be flagged");
	assert.ok(
		cycles.some(
			(scc) =>
				scc.includes("billing-core") && scc.includes("subscription-worker"),
		),
	);

	const matched = matchFileToNodes(
		"packages/billing-sdk/index.ts",
		WORKSPACE_NODES,
	);
	assert.deepEqual(matched, ["billing-v1-contract"]);

	const prop = propagateBlastRadius(WORKSPACE_NODES, WORKSPACE_EDGES, [
		{
			path: "packages/billing-sdk/index.ts",
			isTestFile: false,
			linesAdded: 5,
			linesDeleted: 5,
			removedExports: ["chargeCustomerLegacy"],
			modifiedSignatures: [],
			schemaBreakingChanges: [],
			addedTestAssertions: 0,
			touchedSymbols: ["chargeCustomerLegacy"],
		},
	]);

	const impactedIds = new Set([
		...prop.directImpactedNodes.map((n) => n.nodeId),
		...prop.transitiveImpactedNodes.map((n) => n.nodeId),
	]);
	assert.ok(impactedIds.has("billing-v1-contract"));
	assert.ok(impactedIds.has("checkout-api"));
	assert.ok(impactedIds.has("webhook-dispatcher"));
	assert.ok(impactedIds.has("tenant-acl"));
});

test("all 4 demo scenarios produce monotone RiskScore ordering and accurate MergeDecisions", () => {
	const critical = analyzeContextGraph(
		getDemoScenarioById("critical-schema-and-sdk-break").input,
	);
	const high = analyzeContextGraph(
		getDemoScenarioById("high-signature-drift").input,
	);
	const medium = analyzeContextGraph(
		getDemoScenarioById("medium-approved-migration").input,
	);
	const low = analyzeContextGraph(
		getDemoScenarioById("low-safe-leaf-change").input,
	);

	assert.equal(critical.mergeDecision, "BLOCK");
	assert.equal(critical.severity, "CRITICAL");
	assert.equal(critical.hardInvariantViolated, true);
	assert.ok(
		critical.riskScore >= 85,
		`Expected critical >= 85, got ${critical.riskScore}`,
	);

	assert.ok(high.riskScore >= 55 && high.riskScore < critical.riskScore);
	assert.ok(medium.riskScore < high.riskScore);
	assert.equal(low.mergeDecision, "PASS");
	assert.equal(low.severity, "LOW");
	assert.ok(low.riskScore < 35, `Expected low < 35, got ${low.riskScore}`);

	for (const rep of [critical, high, medium, low]) {
		assert.ok(rep.scoreBreakdown.structuralReachScore <= 30);
		assert.ok(rep.scoreBreakdown.apiContractBreakingScore <= 25);
		assert.ok(rep.scoreBreakdown.adrDriftScore <= 20);
		assert.ok(rep.scoreBreakdown.crossTeamCoordinationScore <= 15);
		assert.ok(rep.scoreBreakdown.verificationGapScore <= 10);
	}
});

test("migration-approved Jira label prevents hard-block on ADR-014 when safe expand migration runs", () => {
	const base = getDemoScenarioById("critical-schema-and-sdk-break").input;
	const withRfc = analyzeContextGraph({
		...base,
		rawDiff: `diff --git a/migrations/20261121_add_ref.sql b/migrations/20261121_add_ref.sql
--- a/migrations/20261121_add_ref.sql
+++ b/migrations/20261121_add_ref.sql
@@ -1,1 +1,2 @@
+ALTER TABLE ledger_entries ADD COLUMN settlement_ref VARCHAR(64) NOT NULL;
diff --git a/tests/billing/migration.test.ts b/tests/billing/migration.test.ts
--- a/tests/billing/migration.test.ts
+++ b/tests/billing/migration.test.ts
@@ -1,1 +1,3 @@
+it('supports settlement_ref', () => { expect(true).toBe(true); });`,
		jiraIssues: [
			{
				...base.jiraIssues[0],
				issueType: "RFC",
				labels: ["migration-approved"],
				hasAcceptanceCriteria: true,
				blockedIssueKeys: [],
				activeIncidentLinks: 0,
			},
		],
	});

	assert.equal(
		withRfc.contractViolations.some(
			(v) => v.ruleCode === "NO_BREAKING_SCHEMA_WITHOUT_MIGRATION",
		),
		false,
	);
	assert.equal(withRfc.hardInvariantViolated, false);
});

test("Rovo agent actions, UI resolvers, webtrigger, and Bitbucket mergeCheck work end-to-end", async () => {
	const state = getMockState();
	state.kvs.clear();
	state.calls.length = 0;

	state.jiraResponses.set("PAY-412", {
		key: "PAY-412",
		id: "10042",
		fields: {
			summary: "Drop legacy currency_cents column",
			issuetype: { name: "Story" },
			priority: { name: "Highest" },
			status: { name: "In Review" },
			labels: ["billing"],
			components: [{ name: "billing-core" }],
			issuelinks: [
				{
					type: { name: "Blocks" },
					outwardIssue: {
						key: "CHK-88",
						fields: { issuetype: { name: "Story" } },
					},
				},
			],
			description: "Cleanup schema",
		},
	});
	state.confluenceResponses = [
		{
			id: "1049201",
			title: "ADR-014: Zero-Downtime Billing Ledger Schema Policy",
			space: { key: "ARCH" },
			body: {
				storage: {
					value: "<p>Zero-downtime ledger schema migration required.</p>",
				},
			},
		},
	];
	state.teamworkEdges = [
		{
			node: {
				id: "team-checkout",
				data: { displayName: "Checkout Platform", leadHandle: "@elena.vance" },
			},
		},
	];

	// 1. Webtrigger ingests Bitbucket PR diff and saves report in KVS keyed by PAY-412
	const criticalDiff = DEMO_SCENARIOS[0].input.rawDiff!;
	assert.deepEqual(
		extractJiraKeysFromPr("[PAY-412] Drop col", "feat/pay-412"),
		["PAY-412"],
	);

	const wtRes = await runWebtrigger({
		method: "POST",
		body: JSON.stringify({
			prId: 842,
			prTitle: "[PAY-412] Drop legacy currency_cents",
			sourceBranch: "feat/pay-412",
			rawDiff: criticalDiff,
		}),
	});
	assert.equal(wtRes.statusCode, 200);
	const wtJson = JSON.parse(wtRes.body);
	assert.equal(wtJson.ok, true);
	assert.equal(wtJson.report.mergeDecision, "BLOCK");
	assert.ok(state.kvs.has("blast_report_issue:PAY-412"));

	// 2. Rovo Actions
	const rovoReport = await analyzePrBlastRadius({ issueKey: "PAY-412" });
	assert.equal(rovoReport.mergeDecision, "BLOCK");

	const adrResult = await queryAdrConstraints({
		nodeOrComponent: "ledger-schema",
	});
	assert.ok(adrResult.totalMatched >= 1);

	const twgTrace = await traceTeamworkBlast({
		targetNodeId: "billing-v1-contract",
	});
	assert.ok(twgTrace.totalImpactedNodes >= 4);
	assert.ok(twgTrace.externalTeamsToNotify.length >= 2);

	const plan = await generateMigrationGatePlan({ issueKey: "PAY-412" });
	assert.equal(plan.expandContractStages.length, 3);
	assert.equal(plan.currentDecision, "BLOCK");

	// 3. UI Kit Resolvers
	const jiraUi = await resolveIssueBlastPanel({
		context: { extension: { issue: { key: "PAY-412" } } },
	});
	assert.equal(jiraUi.issueKey, "PAY-412");
	assert.equal(jiraUi.report.mergeDecision, "BLOCK");

	const bylineUi = await resolveConfluenceAdrByline({
		payload: { pageId: "1049201" },
	});
	assert.equal(bylineUi.governanceStatus, "DRIFT_DETECTED");

	// 4. Companion Bitbucket Merge Check
	state.bitbucketDiffs.set("latest", criticalDiff);
	const bbResult = await runMergeCheck({
		workspace: { uuid: "{ws-1}" },
		repository: { uuid: "{repo-1}" },
		pullrequest: { id: 842 },
	});
	assert.equal(bbResult.success, false);
	assert.ok(bbResult.message.includes("BLOCKED"));

	const safeDiff = DEMO_SCENARIOS[3].input.rawDiff!;
	state.bitbucketDiffs.set("latest", safeDiff);
	const bbSafe = await runMergeCheck({
		workspace: { uuid: "{ws-1}" },
		repository: { uuid: "{repo-1}" },
		pullrequest: { id: 861 },
	});
	assert.equal(bbSafe.success, true);
});
