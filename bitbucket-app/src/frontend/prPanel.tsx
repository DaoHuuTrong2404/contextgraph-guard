import React, { useEffect, useState } from "react";
import ForgeReconciler, {
	Badge,
	Heading,
	Inline,
	Lozenge,
	SectionMessage,
	Spinner,
	Stack,
	Text,
} from "@forge/react";
import { invoke } from "@forge/bridge";
import type { BlastRadiusReport } from "./engine/types.ts";

const BitbucketPrPanel = () => {
	const [report, setReport] = useState<BlastRadiusReport | null>(null);

	useEffect(() => {
		invoke<BlastRadiusReport>("getPrBlastReport").then(setReport);
	}, []);

	if (!report) {
		return (
			<Inline space="space.100">
				<Spinner size="small" />
				<Text>Computing PR dependency blast radius...</Text>
			</Inline>
		);
	}

	const appearance =
		report.mergeDecision === "BLOCK"
			? "removed"
			: report.mergeDecision === "WARN"
				? "moved"
				: "success";

	return (
		<Stack space="space.150">
			<Inline spread="space-between" alignBlock="center">
				<Heading as="h4">ContextGraph Blast Radius</Heading>
				<Inline space="space.100">
					<Lozenge appearance={appearance}>{report.mergeDecision}</Lozenge>
					<Badge>{report.riskScore}/100</Badge>
				</Inline>
			</Inline>

			<SectionMessage
				appearance={report.mergeDecision === "BLOCK" ? "error" : "info"}
				title={report.severity}
			>
				<Text>{report.rovoExecutiveSummary}</Text>
			</SectionMessage>

			<Stack space="space.050">
				{report.mitigationChecklist.map((item, idx) => (
					<Text key={idx}>{`${idx + 1}. ${item}`}</Text>
				))}
			</Stack>
		</Stack>
	);
};

ForgeReconciler.render(
	<React.StrictMode>
		<BitbucketPrPanel />
	</React.StrictMode>,
);
