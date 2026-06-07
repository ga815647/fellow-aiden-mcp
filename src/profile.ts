import { z } from "zod";

/**
 * Brew-profile validation, ported from the constraints in the open-source
 * `fellow-aiden` Python package (fellow_aiden/profile.py) plus the array-length
 * rules the task requires (which the Python lib does NOT enforce):
 * `ssPulseTemperatures.length === ssPulsesNumber` and the batch equivalent.
 */

// ratio: 14, 14.5, 15, … 20 (0.5 steps) → 13 values
const RATIO_VALUES = Array.from({ length: 13 }, (_, i) => 14 + i * 0.5);
// bloomRatio: 1, 1.5, 2, 2.5, 3
const BLOOM_RATIO_VALUES = [1, 1.5, 2, 2.5, 3];
// temperatures (°C): 50, 50.5, … 99 (0.5 steps) → 99 values
const TEMP_VALUES = Array.from({ length: 99 }, (_, i) => 50 + i * 0.5);

// Multiples of 0.5 are exactly representable in IEEE-754, so Set membership is exact.
const RATIO_SET = new Set(RATIO_VALUES);
const BLOOM_RATIO_SET = new Set(BLOOM_RATIO_VALUES);
const TEMP_SET = new Set(TEMP_VALUES);

// Aiden title charset (verbatim from profile.py): letters, digits, space and
// ! @ # $ % & * - + ? / . , : ) (   — the `/` is escaped for the regex literal.
const TITLE_RE = /^[A-Za-z0-9 !@#$%&*\-+?\/.,:)(]+$/;

function previewSet(values: number[]): string {
	if (values.length <= 5) return values.join(", ");
	return `${values[0]}, ${values[1]}, ${values[2]}, … ${values[values.length - 1]}`;
}

function numberOneOf(set: Set<number>, values: number[], label: string) {
	return z.number().refine((v) => set.has(v), {
		message: `${label} must be one of {${previewSet(values)}}`,
	});
}

const temperature = (label: string) => numberOneOf(TEMP_SET, TEMP_VALUES, label);

/**
 * Per-field zod shape. Used directly as the MCP tool `inputSchema` (so the
 * generated JSON Schema documents every enum/range to the model), and wrapped in
 * `profileObjectSchema` below for the cross-field length checks.
 */
export const profileShape = {
	profileType: z.number().int().default(0).describe("Profile type. Use 0."),
	title: z
		.string()
		.max(50)
		.regex(TITLE_RE, {
			message:
				"title may contain only letters, digits, spaces and ! @ # $ % & * - + ? / . , : ) ( (1–50 chars)",
		})
		.describe("Profile name, 1–50 chars. Allowed: A-Z a-z 0-9 space ! @ # $ % & * - + ? / . , : ) ("),
	ratio: numberOneOf(RATIO_SET, RATIO_VALUES, "ratio").describe(
		"Water-to-coffee ratio, one of 14, 14.5, …, 20 (0.5 steps).",
	),
	bloomEnabled: z.boolean().describe("Whether the bloom phase is enabled."),
	bloomRatio: numberOneOf(BLOOM_RATIO_SET, BLOOM_RATIO_VALUES, "bloomRatio").describe(
		"Bloom water ratio, one of 1, 1.5, 2, 2.5, 3.",
	),
	bloomDuration: z.number().int().min(1).max(120).describe("Bloom duration in seconds, 1–120."),
	bloomTemperature: temperature("bloomTemperature").describe(
		"Bloom water temperature °C, one of 50, 50.5, …, 99 (0.5 steps).",
	),
	ssPulsesEnabled: z.boolean().describe("Whether single-serve pulses are enabled."),
	ssPulsesNumber: z
		.number()
		.int()
		.min(1)
		.max(10)
		.describe("Number of single-serve pulses, 1–10. MUST equal ssPulseTemperatures length."),
	ssPulsesInterval: z
		.number()
		.int()
		.min(5)
		.max(60)
		.describe("Seconds between single-serve pulses, 5–60."),
	ssPulseTemperatures: z
		.array(temperature("ssPulseTemperatures[]"))
		.min(1)
		.max(10)
		.describe(
			"Per-pulse temperatures °C (each one of 50, 50.5, …, 99). Length MUST equal ssPulsesNumber.",
		),
	batchPulsesEnabled: z.boolean().describe("Whether batch pulses are enabled."),
	batchPulsesNumber: z
		.number()
		.int()
		.min(1)
		.max(10)
		.describe("Number of batch pulses, 1–10. MUST equal batchPulseTemperatures length."),
	batchPulsesInterval: z
		.number()
		.int()
		.min(5)
		.max(60)
		.describe("Seconds between batch pulses, 5–60."),
	batchPulseTemperatures: z
		.array(temperature("batchPulseTemperatures[]"))
		.min(1)
		.max(10)
		.describe(
			"Per-pulse temperatures °C (each one of 50, 50.5, …, 99). Length MUST equal batchPulsesNumber.",
		),
};

export const profileObjectSchema = z
	.object(profileShape)
	.refine((p) => p.ssPulseTemperatures.length === p.ssPulsesNumber, {
		message: "ssPulseTemperatures length must equal ssPulsesNumber",
		path: ["ssPulseTemperatures"],
	})
	.refine((p) => p.batchPulseTemperatures.length === p.batchPulsesNumber, {
		message: "batchPulseTemperatures length must equal batchPulsesNumber",
		path: ["batchPulseTemperatures"],
	});

export type BrewProfile = z.infer<typeof profileObjectSchema>;

/** Flatten a ZodError into `path: message` strings for readable tool errors. */
export function issuesToArray(error: z.ZodError): string[] {
	return error.issues.map((issue) => {
		const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
		return `${path}: ${issue.message}`;
	});
}

export function formatIssues(error: z.ZodError): string {
	return issuesToArray(error)
		.map((s) => `  - ${s}`)
		.join("\n");
}
