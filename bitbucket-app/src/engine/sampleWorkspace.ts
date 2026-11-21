import type {
	AnalysisInput,
	ConfluenceAdrConstraint,
	GraphEdge,
	GraphNode,
	JiraContextIssue,
	TeamworkOwnerNode,
} from "./types.ts";

export const WORKSPACE_TEAMS: TeamworkOwnerNode[] = [
	{
		teamId: "team-billing",
		teamName: "Billing Ledger Core",
		leadHandle: "@minh.tran",
		slackChannel: "#billing-eng",
		onCallLoad: "ELEVATED",
	},
	{
		teamId: "team-checkout",
		teamName: "Checkout & Cart Experience",
		leadHandle: "@elena.vance",
		slackChannel: "#checkout-platform",
		onCallLoad: "CRITICAL",
	},
	{
		teamId: "team-webhooks",
		teamName: "Enterprise Webhook Delivery",
		leadHandle: "@diego.silva",
		slackChannel: "#edge-webhooks",
		onCallLoad: "NORMAL",
	},
	{
		teamId: "team-reporting",
		teamName: "Revenue & Tax Analytics",
		leadHandle: "@priya.nair",
		slackChannel: "#finops-data",
		onCallLoad: "NORMAL",
	},
	{
		teamId: "team-identity",
		teamName: "Auth & Tenant Permissions",
		leadHandle: "@sam.chen",
		slackChannel: "#iam-core",
		onCallLoad: "NORMAL",
	},
];

export const WORKSPACE_NODES: GraphNode[] = [
	{
		id: "billing-core",
		label: "Billing Ledger Service",
		kind: "service",
		tier: "tier-0",
		ownerTeamId: "team-billing",
		filePatterns: ["services/billing/**"],
		ari: "ari:cloud:compass:demo:component/billing-core",
	},
	{
		id: "billing-v1-contract",
		label: "Billing Public SDK & OpenAPI v1",
		kind: "api-contract",
		tier: "tier-0",
		ownerTeamId: "team-billing",
		filePatterns: ["packages/billing-sdk/**", "contracts/billing-v1.yaml"],
	},
	{
		id: "ledger-schema",
		label: "PostgreSQL Ledger Table Schema",
		kind: "schema",
		tier: "tier-0",
		ownerTeamId: "team-billing",
		filePatterns: ["migrations/**", "db/schema/**"],
	},
	{
		id: "idempotency-guard",
		label: "Payment Idempotency Middleware",
		kind: "module",
		tier: "tier-0",
		ownerTeamId: "team-billing",
		filePatterns: ["services/billing/idempotency*"],
	},
	{
		id: "checkout-api",
		label: "Checkout Orchestrator API",
		kind: "service",
		tier: "tier-0",
		ownerTeamId: "team-checkout",
		filePatterns: ["services/checkout/**"],
	},
	{
		id: "subscription-worker",
		label: "Recurring Renewal Worker",
		kind: "service",
		tier: "tier-1",
		ownerTeamId: "team-billing",
		filePatterns: ["workers/renewal/**"],
	},
	{
		id: "webhook-dispatcher",
		label: "Outbound Merchant Webhooks",
		kind: "service",
		tier: "tier-1",
		ownerTeamId: "team-webhooks",
		filePatterns: ["services/webhooks/**"],
	},
	{
		id: "tax-aggregator",
		label: "Multi-Region Tax Aggregator",
		kind: "service",
		tier: "tier-2",
		ownerTeamId: "team-reporting",
		filePatterns: ["services/tax/**"],
	},
	{
		id: "invoice-pdf-gen",
		label: "Customer Invoice Renderer",
		kind: "module",
		tier: "tier-2",
		ownerTeamId: "team-reporting",
		filePatterns: ["services/invoices/**"],
	},
	{
		id: "tenant-acl",
		label: "Tenant Entitlements Guard",
		kind: "service",
		tier: "tier-1",
		ownerTeamId: "team-identity",
		filePatterns: ["services/acl/**"],
	},
];

export const WORKSPACE_EDGES: GraphEdge[] = [
	{
		id: "e1",
		source: "billing-core",
		target: "ledger-schema",
		kind: "depends_on",
		couplingWeight: 0.95,
		criticalPath: true,
	},
	{
		id: "e2",
		source: "billing-core",
		target: "billing-v1-contract",
		kind: "exposes_contract",
		couplingWeight: 0.92,
		criticalPath: true,
		contractVersion: "1.4.0",
	},
	{
		id: "e3",
		source: "billing-core",
		target: "idempotency-guard",
		kind: "depends_on",
		couplingWeight: 0.9,
		criticalPath: true,
	},
	{
		id: "e4",
		source: "checkout-api",
		target: "billing-v1-contract",
		kind: "calls",
		couplingWeight: 0.92,
		criticalPath: true,
	},
	{
		id: "e5",
		source: "checkout-api",
		target: "idempotency-guard",
		kind: "calls",
		couplingWeight: 0.88,
		criticalPath: true,
	},
	{
		id: "e6",
		source: "subscription-worker",
		target: "billing-v1-contract",
		kind: "calls",
		couplingWeight: 0.84,
		criticalPath: true,
	},
	{
		id: "e7",
		source: "webhook-dispatcher",
		target: "checkout-api",
		kind: "consumes_event",
		couplingWeight: 0.78,
		criticalPath: false,
	},
	{
		id: "e8",
		source: "tax-aggregator",
		target: "ledger-schema",
		kind: "depends_on",
		couplingWeight: 0.75,
		criticalPath: false,
	},
	{
		id: "e9",
		source: "invoice-pdf-gen",
		target: "tax-aggregator",
		kind: "depends_on",
		couplingWeight: 0.7,
		criticalPath: false,
	},
	{
		id: "e10",
		source: "tenant-acl",
		target: "subscription-worker",
		kind: "consumes_event",
		couplingWeight: 0.65,
		criticalPath: false,
	},
	// Intentional cyclic feedback loop between billing-core and subscription-worker
	// to demonstrate cycle-safe propagation & Tarjan SCC detection
	{
		id: "e11",
		source: "billing-core",
		target: "subscription-worker",
		kind: "depends_on",
		couplingWeight: 0.52,
		criticalPath: false,
	},
];

export const WORKSPACE_ADRS: ConfluenceAdrConstraint[] = [
	{
		pageId: "1049201",
		title: "ADR-014: Zero-Downtime Billing Ledger Schema Policy",
		spaceKey: "ARCH",
		status: "ACCEPTED",
		ruleCode: "NO_BREAKING_SCHEMA_WITHOUT_MIGRATION",
		hardBlock: true,
		boundNodeIds: ["ledger-schema", "billing-core"],
		summary:
			"Columns on ledger_entries cannot be dropped or altered destructively without expand-contract rollout and Jira migration-approved label.",
		url: "/wiki/spaces/ARCH/pages/1049201",
	},
	{
		pageId: "1049355",
		title: "ADR-017: Frozen Public Billing SDK v1 Exports",
		spaceKey: "ARCH",
		status: "ACCEPTED",
		ruleCode: "FORBIDDEN_PUBLIC_EXPORT_REMOVAL",
		hardBlock: true,
		boundNodeIds: ["billing-v1-contract"],
		summary:
			"Public SDK exports consumed by Checkout & Renewal workers must retain deprecated aliases until v2 major cutover.",
		url: "/wiki/spaces/ARCH/pages/1049355",
	},
	{
		pageId: "1049412",
		title: "ADR-019: Mandatory Payment Idempotency Guard",
		spaceKey: "SEC",
		status: "ACCEPTED",
		ruleCode: "IDEMPOTENCY_GUARD_REQUIRED",
		hardBlock: false,
		boundNodeIds: ["idempotency-guard", "checkout-api"],
		summary:
			"Any signature change in payment idempotency handlers requires cross-team sign-off and replay test verification.",
		url: "/wiki/spaces/SEC/pages/1049412",
	},
	{
		pageId: "1049580",
		title: "ADR-022: Multi-Team Contract Change Sign-off",
		spaceKey: "ENG",
		status: "ACCEPTED",
		ruleCode: "MULTI_TEAM_SIGNOFF_REQUIRED",
		hardBlock: false,
		boundNodeIds: ["billing-v1-contract", "checkout-api", "ledger-schema"],
		summary:
			"Breaking interface changes impacting >= 2 downstream teams require explicit lead review before merge.",
		url: "/wiki/spaces/ENG/pages/1049580",
	},
];

export interface DemoScenarioMeta {
	id: string;
	label: string;
	tagline: string;
	input: AnalysisInput;
}

const JIRA_BLOCKED_PAYMENT: JiraContextIssue[] = [
	{
		key: "PAY-412",
		summary:
			"Cleanup legacy currency_cents column and simplify chargeCustomer export",
		issueType: "Story",
		priority: "Highest",
		status: "In Review",
		labels: ["tech-debt", "billing-ledger"],
		hasAcceptanceCriteria: false,
		blockedIssueKeys: ["CHK-88", "FIN-102"],
		activeIncidentLinks: 1,
		components: ["billing-core", "ledger-schema"],
		ari: "ari:cloud:jira:demo:issue/PAY-412",
	},
];

const JIRA_APPROVED_MIGRATION: JiraContextIssue[] = [
	{
		key: "PAY-508",
		summary: "RFC: Expand-contract dual-write for multi-currency tax precision",
		issueType: "RFC",
		priority: "High",
		status: "Approved",
		labels: ["migration-approved", "adr-014-compliant"],
		hasAcceptanceCriteria: true,
		blockedIssueKeys: [],
		activeIncidentLinks: 0,
		components: ["tax-aggregator"],
		ari: "ari:cloud:jira:demo:issue/PAY-508",
	},
];

const JIRA_SAFE_TEST: JiraContextIssue[] = [
	{
		key: "FIN-214",
		summary:
			"Add PDF invoice footer localization tests and currency formatting helper",
		issueType: "Task",
		priority: "Low",
		status: "In Progress",
		labels: ["tests", "localization"],
		hasAcceptanceCriteria: true,
		blockedIssueKeys: [],
		activeIncidentLinks: 0,
		components: ["invoice-pdf-gen"],
		ari: "ari:cloud:jira:demo:issue/FIN-214",
	},
];

export const DEMO_SCENARIOS: DemoScenarioMeta[] = [
	{
		id: "critical-schema-and-sdk-break",
		label: "PR #842 — Critical Breaking DDL + Removed SDK Export",
		tagline:
			"Drops ledger column & deletes exported SDK helper across 4 teams without migration RFC",
		input: {
			prId: 842,
			prTitle:
				"[PAY-412] Drop legacy currency_cents column and prune billing SDK v1",
			sourceBranch: "feat/pay-412-drop-legacy-cents",
			targetBranch: "main",
			authorTeamId: "team-billing",
			dataSource: "demo-fixture",
			nodes: WORKSPACE_NODES,
			edges: WORKSPACE_EDGES,
			jiraIssues: JIRA_BLOCKED_PAYMENT,
			adrs: WORKSPACE_ADRS,
			teams: WORKSPACE_TEAMS,
			rawDiff: `diff --git a/migrations/20261120_drop_cents.sql b/migrations/20261120_drop_cents.sql
--- a/migrations/20261120_drop_cents.sql
+++ b/migrations/20261120_drop_cents.sql
@@ -1,2 +1,4 @@
+ALTER TABLE ledger_entries DROP COLUMN currency_cents;
+ALTER TABLE ledger_entries ADD COLUMN settlement_ref VARCHAR(64) NOT NULL;
diff --git a/packages/billing-sdk/index.ts b/packages/billing-sdk/index.ts
--- a/packages/billing-sdk/index.ts
+++ b/packages/billing-sdk/index.ts
@@ -14,7 +14,6 @@
-export async function chargeCustomerLegacy(customerId: string, amountCents: number): Promise<string> {
-  return executeCharge(customerId, amountCents);
-}
+export async function executeModernCharge(customerId: string, minorUnits: bigint): Promise<string> {
+  return executeCharge(customerId, Number(minorUnits));
+}
diff --git a/services/billing/idempotency.ts b/services/billing/idempotency.ts
--- a/services/billing/idempotency.ts
+++ b/services/billing/idempotency.ts
@@ -5,3 +5,3 @@
-export function assertIdempotencyKey(key: string, ttlSeconds: number): boolean {
+export function assertIdempotencyKey(key: string): boolean {
   return key.length > 8;
 }`,
		},
	},
	{
		id: "high-signature-drift",
		label: "PR #849 — Checkout Signature Drift (No Unit Tests)",
		tagline:
			"Modifies idempotency & checkout orchestration exports with zero test updates",
		input: {
			prId: 849,
			prTitle: "[CHK-91] Refactor checkout retry payload signature",
			sourceBranch: "refactor/chk-91-retry",
			targetBranch: "main",
			authorTeamId: "team-checkout",
			dataSource: "demo-fixture",
			nodes: WORKSPACE_NODES,
			edges: WORKSPACE_EDGES,
			jiraIssues: [
				{
					key: "CHK-91",
					summary: "Simplify checkout retry backoff parameters",
					issueType: "Story",
					priority: "High",
					status: "In Review",
					labels: ["checkout"],
					hasAcceptanceCriteria: false,
					blockedIssueKeys: ["WHK-44"],
					activeIncidentLinks: 0,
					components: ["checkout-api"],
				},
			],
			adrs: WORKSPACE_ADRS,
			teams: WORKSPACE_TEAMS,
			rawDiff: `diff --git a/services/checkout/orchestrator.ts b/services/checkout/orchestrator.ts
--- a/services/checkout/orchestrator.ts
+++ b/services/checkout/orchestrator.ts
@@ -10,6 +10,5 @@
-export async function dispatchCheckout(cartId: string, idempotencyKey: string, retryCount: number): Promise<boolean> {
+export async function dispatchCheckout(cartId: string, strictMode: boolean): Promise<boolean> {
   return Boolean(cartId && strictMode);
 }
-export function legacyCheckoutFallback(cartId: string): boolean {
-  return Boolean(cartId);
-}`,
		},
	},
	{
		id: "medium-approved-migration",
		label: "PR #855 — RFC-Approved Tax Expand Migration",
		tagline:
			"Authorized RFC migration with unit tests; warns only for cross-team visibility",
		input: {
			prId: 855,
			prTitle: "[PAY-508] Expand nullable tax_basis_bp column with default 0",
			sourceBranch: "feat/pay-508-tax-expand",
			targetBranch: "main",
			authorTeamId: "team-billing",
			dataSource: "demo-fixture",
			nodes: WORKSPACE_NODES,
			edges: WORKSPACE_EDGES,
			jiraIssues: JIRA_APPROVED_MIGRATION,
			adrs: WORKSPACE_ADRS,
			teams: WORKSPACE_TEAMS,
			rawDiff: `diff --git a/migrations/20261121_tax_basis_expand.sql b/migrations/20261121_tax_basis_expand.sql
--- a/migrations/20261121_tax_basis_expand.sql
+++ b/migrations/20261121_tax_basis_expand.sql
@@ -1,1 +1,2 @@
+ALTER TABLE ledger_entries ADD COLUMN tax_basis_bp INTEGER DEFAULT 0;
diff --git a/services/tax/calculator.ts b/services/tax/calculator.ts
--- a/services/tax/calculator.ts
+++ b/services/tax/calculator.ts
@@ -8,2 +8,3 @@
-export function computeRegionalTax(amountMinor: number, basisPoints: number): number {
+export function computeRegionalTax(amountMinor: number, basisPoints: number, roundingMode: string): number {
   return Math.round((amountMinor * basisPoints) / 10000);
 }
diff --git a/tests/tax/calculator.test.ts b/tests/tax/calculator.test.ts
--- a/tests/tax/calculator.test.ts
+++ b/tests/tax/calculator.test.ts
@@ -1,2 +1,7 @@
+it('computes 8.25% tax accurately', () => {
+  expect(computeRegionalTax(10000, 825, 'HALF_UP')).toBe(825);
+});
+it('handles zero basis points', () => {
+  expect(computeRegionalTax(10000, 0, 'HALF_UP')).toBe(0);
+});`,
		},
	},
	{
		id: "low-safe-leaf-change",
		label: "PR #861 — Safe Leaf Invoice Formatting + Tests",
		tagline:
			"Touches leaf invoice node with 2 new assertions and full Jira acceptance criteria",
		input: {
			prId: 861,
			prTitle:
				"[FIN-214] Add localized invoice footer formatter and test coverage",
			sourceBranch: "feat/fin-214-footer",
			targetBranch: "main",
			authorTeamId: "team-reporting",
			dataSource: "demo-fixture",
			nodes: WORKSPACE_NODES,
			edges: WORKSPACE_EDGES,
			jiraIssues: JIRA_SAFE_TEST,
			adrs: WORKSPACE_ADRS,
			teams: WORKSPACE_TEAMS,
			rawDiff: `diff --git a/services/invoices/footer.ts b/services/invoices/footer.ts
--- a/services/invoices/footer.ts
+++ b/services/invoices/footer.ts
@@ -2,1 +2,4 @@
 export function formatInvoiceFooter(locale: string, taxId: string): string {
+  const cleanLocale = locale.trim() || 'en-US';
+  return \`\${cleanLocale} | VAT: \${taxId}\`;
 }
diff --git a/services/invoices/footer.test.ts b/services/invoices/footer.test.ts
--- a/services/invoices/footer.test.ts
+++ b/services/invoices/footer.test.ts
@@ -1,1 +1,7 @@
+test('formats localized footer', () => {
+  assert.equal(formatInvoiceFooter('vi-VN', '0312345678'), 'vi-VN | VAT: 0312345678');
+});
+test('falls back to en-US', () => {
+  assert.equal(formatInvoiceFooter('', '000'), 'en-US | VAT: 000');
+});`,
		},
	},
];

export function getDemoScenarioById(id: string | undefined): DemoScenarioMeta {
	return DEMO_SCENARIOS.find((s) => s.id === id) || DEMO_SCENARIOS[0];
}
