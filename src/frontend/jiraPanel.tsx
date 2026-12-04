import React, { useEffect, useState } from "react";
import ForgeReconciler, {
	Badge,
	Box,
	Button,
	ButtonGroup,
	Heading,
	Inline,
	Lozenge,
	SectionMessage,
	Spinner,
	Stack,
	Text,
} from "@forge/react";
import { invoke } from "@forge/bridge";
import type { BlastRadiusReport, MergeDecision } from "../engine/types";

interface IssuePanelResponse {
	issueKey: string;
	report: BlastRadiusReport;
	scenarios: Array<{ id: string; label: string; tagline: string }>;
}

function decisionAppearance(
	decision: MergeDecision,
): "removed" | "moved" | "success" {
	if (decision === "BLOCK") return "removed";
	if (decision === "WARN") return "moved";
	return "success";
}

function messageAppearance(
	decision: MergeDecision,
): "error" | "warning" | "success" {
	if (decision === "BLOCK") return "error";
	if (decision === "WARN") return "warning";
	return "success";
}

const JiraBlastPanel = () => {
	const [data, setData] = useState<IssuePanelResponse | null>(null);
	const [loading, setLoading] = useState<boolean>(true);
	const [activeScenario, setActiveScenario] = useState<string>("");

	const loadPanel = async (scenarioId?: string, refreshLive?: boolean) => {
		setLoading(true);
		try {
			const response = await invoke<IssuePanelResponse>("getIssueBlastRadius", {
				scenarioId: scenarioId || undefined,
				refreshLive: refreshLive || undefined,
			});
			setData(response);
			setActiveScenario(scenarioId || "");
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		void loadPanel();
	}, []);

	if (loading || !data) {
		return (
			<Box padding="space.200">
				<Inline space="space.100" alignBlock="center">
					<Spinner size="medium" />
					<Text>
						Traversing Teamwork Graph, Confluence ADRs, and PR dependency blast
						radius...
					</Text>
				</Inline>
			</Box>
		);
	}

	const { report, scenarios, issueKey } = data;
	const breakdown = report.scoreBreakdown;

	return (
		<Stack space="space.200">
			<Inline spread="space-between" alignBlock="center">
				<Heading as="h3">ContextGraph Guard ({issueKey})</Heading>
				<Inline space="space.100">
					<Lozenge appearance={decisionAppearance(report.mergeDecision)}>
						MERGE GATE: {report.mergeDecision}
					</Lozenge>
					<Badge appearance={report.riskScore >= 75 ? "removed" : "primary"}>
						{report.riskScore}/100
					</Badge>
				</Inline>
			</Inline>

			<SectionMessage
				title={`${report.severity} RISK — ${report.prTitle}`}
				appearance={messageAppearance(report.mergeDecision)}
			>
				<Text>{report.rovoExecutiveSummary}</Text>
			</SectionMessage>

			<Box padding="space.150">
				<Stack space="space.075">
					<Heading as="h4">5-Axis Risk Breakdown</Heading>
					<Text>Structural Reach (0-30): {breakdown.structuralReachScore}</Text>
					<Text>
						API & Schema Breaking (0-25): {breakdown.apiContractBreakingScore}
					</Text>
					<Text>Confluence ADR Drift (0-20): {breakdown.adrDriftScore}</Text>
					<Text>
						Cross-Team Coordination (0-15):{" "}
						{breakdown.crossTeamCoordinationScore}
					</Text>
					<Text>
						Test & Acceptance Gap (0-10): {breakdown.verificationGapScore}
					</Text>
				</Stack>
			</Box>

			{report.contractViolations.length > 0 && (
				<Stack space="space.100">
					<Heading as="h4">Violated Confluence ADRs</Heading>
					{report.contractViolations.map((v) => (
						<SectionMessage
							key={`${v.adrPageId}-${v.nodeId}`}
							appearance="warning"
							title={v.adrTitle}
						>
							<Text>{v.reason}</Text>
						</SectionMessage>
					))}
				</Stack>
			)}

			{report.crossTeamBlast.length > 0 && (
				<Stack space="space.075">
					<Heading as="h4">
						Cross-Team Teamwork Graph Blast ({report.crossTeamBlast.length})
					</Heading>
					{report.crossTeamBlast.map((team) => (
						<Text key={team.teamId}>
							{team.teamName} ({team.leadHandle}, on-call: {team.onCallLoad}) —
							impacted: {team.impactedNodeIds.join(", ")}
						</Text>
					))}
				</Stack>
			)}

			<Stack space="space.075">
				<Heading as="h4">Required Mitigation Checklist</Heading>
				{report.mitigationChecklist.map((step, idx) => (
					<Text key={idx}>{`${idx + 1}. ${step}`}</Text>
				))}
			</Stack>

			<Stack space="space.100">
				<Heading as="h4">Evaluate Simulation Scenarios</Heading>
				<ButtonGroup>
					<Button
						appearance={activeScenario === "" ? "primary" : "default"}
						onClick={() => void loadPanel(undefined, true)}
					>
						Live Jira & ADR
					</Button>
					{scenarios.map((s) => (
						<Button
							key={s.id}
							appearance={activeScenario === s.id ? "primary" : "default"}
							onClick={() => void loadPanel(s.id)}
						>
							{s.label.split("—")[0].trim()}
						</Button>
					))}
				</ButtonGroup>
			</Stack>
		</Stack>
	);
};

ForgeReconciler.render(
	<React.StrictMode>
		<JiraBlastPanel />
	</React.StrictMode>,
);
