import React, { useEffect, useState } from "react";
import ForgeReconciler, {
	Heading,
	Inline,
	Lozenge,
	SectionMessage,
	Spinner,
	Stack,
	Text,
} from "@forge/react";
import { invoke } from "@forge/bridge";

interface ConfluenceAdrBylineResponse {
	adr: {
		pageId: string;
		title: string;
		spaceKey: string;
		status: string;
		ruleCode: string;
		hardBlock: boolean;
		summary: string;
	};
	boundNodes: Array<{ id: string; label: string; tier?: string }>;
	activeViolations: Array<{
		prId: string;
		prTitle: string;
		riskScore: number;
		mergeDecision: string;
		reason: string;
	}>;
	governanceStatus: "DRIFT_DETECTED" | "COMPLIANT";
}

const ConfluenceAdrByline = () => {
	const [data, setData] = useState<ConfluenceAdrBylineResponse | null>(null);

	useEffect(() => {
		invoke<ConfluenceAdrBylineResponse>("getConfluenceAdrStatus").then(setData);
	}, []);

	if (!data) {
		return (
			<Inline space="space.100">
				<Spinner size="small" />
				<Text>Checking active PR drift against ADR invariants...</Text>
			</Inline>
		);
	}

	return (
		<Stack space="space.150">
			<Inline spread="space-between" alignBlock="center">
				<Heading as="h4">{data.adr.title}</Heading>
				<Lozenge
					appearance={
						data.governanceStatus === "DRIFT_DETECTED" ? "removed" : "success"
					}
				>
					{data.governanceStatus === "DRIFT_DETECTED"
						? "ACTIVE PR DRIFT"
						: "COMPLIANT"}
				</Lozenge>
			</Inline>

			<Text>
				Rule: {data.adr.ruleCode} | Hard Block:{" "}
				{data.adr.hardBlock ? "YES" : "NO"}
			</Text>
			<Text>
				Protected Nodes:{" "}
				{data.boundNodes
					.map((n) => `${n.label} (${n.tier || "tier-2"})`)
					.join(", ")}
			</Text>

			{data.activeViolations.length > 0 ? (
				data.activeViolations.map((v) => (
					<SectionMessage
						key={`${v.prId}-${v.reason}`}
						appearance="error"
						title={`PR #${v.prId} (${v.riskScore}/100 - ${v.mergeDecision})`}
					>
						<Text>{v.reason}</Text>
					</SectionMessage>
				))
			) : (
				<SectionMessage appearance="success" title="Zero Active Violations">
					<Text>All open Bitbucket PRs respect this ADR invariant.</Text>
				</SectionMessage>
			)}
		</Stack>
	);
};

ForgeReconciler.render(
	<React.StrictMode>
		<ConfluenceAdrByline />
	</React.StrictMode>,
);
