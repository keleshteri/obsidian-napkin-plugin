import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
	CallToolRequestSchema,
	ErrorCode,
	ListToolsRequestSchema,
	McpError,
} from "@modelcontextprotocol/sdk/types.js";
import * as fs from "node:fs";
import * as path from "node:path";

// ─── Config ───────────────────────────────────────────────────────────────────

const NAPKIN_API_TOKEN = process.env.NAPKIN_API_TOKEN ?? "";
const VAULT_PATH =
	process.env.NAPKIN_VAULT_PATH ??
	"/Volumes/Dev/Development/Projects/obsidian/guild-obsidian-vault";
const ATTACHMENT_FOLDER = process.env.NAPKIN_ATTACHMENT_FOLDER ?? "napkin-visuals";
const API_BASE = "https://api.napkin.ai/v1";

// ─── Napkin API ───────────────────────────────────────────────────────────────

interface NapkinRequestBody {
	format: "svg" | "png" | "ppt";
	content: string;
	context?: string;
	language?: string;
	style_id?: string;
	visual_query?: string;
	number_of_visuals?: number;
	transparent_background?: boolean;
	color_mode?: "light" | "dark" | "both";
	orientation?: "auto" | "horizontal" | "vertical" | "square";
	text_extraction_mode?: "auto" | "rewrite" | "preserve";
	sort_strategy?: "relevance" | "variation" | "random";
	width?: number;
	height?: number;
}

interface NapkinGeneratedFile {
	url: string;
	visual_id: string;
	visual_query?: string;
	style_id: string;
	width: number;
	height: number;
}

interface NapkinStatusResponse {
	id: string;
	status: "pending" | "completed" | "failed";
	request: NapkinRequestBody;
	generated_files?: NapkinGeneratedFile[];
	warnings?: Array<{ message: string; code: string }>;
	error?: { message: string; code: string };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function apiCreateVisual(
	token: string,
	body: NapkinRequestBody
): Promise<NapkinStatusResponse> {
	const res = await fetch(`${API_BASE}/visual`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify(body),
	});

	if (res.status === 401) throw new Error("Invalid NAPKIN_API_TOKEN.");
	if (res.status === 429) {
		const d = (await res.json()) as { retry_after?: number };
		throw new Error(`Rate limit exceeded. Retry in ${d?.retry_after ?? "a few"} seconds.`);
	}
	if (!res.ok) {
		const d = (await res.json().catch(() => ({}))) as { message?: string };
		throw new Error(d?.message ?? `Napkin API error ${res.status}`);
	}

	return res.json() as Promise<NapkinStatusResponse>;
}

async function apiGetStatus(
	token: string,
	id: string
): Promise<NapkinStatusResponse> {
	const res = await fetch(`${API_BASE}/visual/${id}/status`, {
		headers: {
			Accept: "application/json",
			Authorization: `Bearer ${token}`,
		},
	});

	if (!res.ok) {
		const d = (await res.json().catch(() => ({}))) as { message?: string };
		throw new Error(d?.message ?? `Status check failed: ${res.status}`);
	}

	return res.json() as Promise<NapkinStatusResponse>;
}

async function apiDownloadFile(token: string, url: string): Promise<Buffer> {
	const res = await fetch(url, {
		headers: { Authorization: `Bearer ${token}` },
	});

	if (!res.ok) throw new Error(`File download failed: ${res.status}`);

	return Buffer.from(await res.arrayBuffer());
}

// ─── File helpers ─────────────────────────────────────────────────────────────

function ensureOutputDir(outputPath: string) {
	if (!fs.existsSync(outputPath)) {
		fs.mkdirSync(outputPath, { recursive: true });
	}
}

function uniqueFilePath(dir: string, filename: string): string {
	const ext = path.extname(filename);
	const base = path.basename(filename, ext);
	let candidate = path.join(dir, filename);
	let i = 1;
	while (fs.existsSync(candidate)) {
		candidate = path.join(dir, `${base}-${i}${ext}`);
		i++;
	}
	return candidate;
}

// ─── Tool: generate_napkin_visual ────────────────────────────────────────────

const TOOL_SCHEMA = {
	name: "generate_napkin_visual",
	description:
		"Generate an AI-powered visual from text using the Napkin AI API. " +
		"The visual is saved to the Obsidian vault and Obsidian embed code is returned. " +
		"Use this whenever you want to create a diagram, mindmap, flowchart, timeline, or any visual to accompany note content.",
	inputSchema: {
		type: "object" as const,
		properties: {
			content: {
				type: "string",
				description: "Main text content to visualize (required). Keep it concise — bullet points or short paragraphs work best.",
			},
			context: {
				type: "string",
				description: "Optional background context not shown in the visual (e.g. the surrounding note topic).",
			},
			format: {
				type: "string",
				enum: ["svg", "png", "ppt"],
				default: "svg",
				description: "Output format. SVG is recommended (scalable, looks great in Obsidian).",
			},
			visual_query: {
				type: "string",
				description: 'Optional layout type hint: "mindmap", "flowchart", "timeline", "process", "comparison", "hierarchy". Leave empty for auto-select.',
			},
			style_id: {
				type: "string",
				description:
					"Optional style preset ID. Built-in IDs: " +
					"CDQPRVVJCSTPRBBCD5Q6AWR (Vibrant Strokes), " +
					"CDQPRVVJCSTPRBBKDXK78 (Glowful Breeze), " +
					"D1GPWS1DDHMPWSBK (Sketch Notes), " +
					"CSQQ4VB1DGPP4V31CDNJTVKFBXK6JV3C (Elegant Outline), " +
					"CSQQ4VB1DGPQ6TBECXP6ABB3DXP6YWG (Monochrome Pro). " +
					"Leave empty for default.",
			},
			color_mode: {
				type: "string",
				enum: ["light", "dark", "both"],
				default: "light",
				description: "Color theme. Use 'both' to generate light + dark variants.",
			},
			orientation: {
				type: "string",
				enum: ["auto", "horizontal", "vertical", "square"],
				default: "auto",
			},
			number_of_visuals: {
				type: "number",
				minimum: 1,
				maximum: 4,
				default: 1,
				description: "Number of layout variations to generate (1–4).",
			},
			transparent_background: {
				type: "boolean",
				default: false,
			},
			language: {
				type: "string",
				default: "en-US",
				description: "BCP 47 language tag of the content (e.g. en-US, fr-FR, ja-JP).",
			},
			text_extraction_mode: {
				type: "string",
				enum: ["auto", "rewrite", "preserve"],
				default: "auto",
				description: "'rewrite' optimizes text for visuals; 'preserve' keeps it verbatim.",
			},
		},
		required: ["content"],
	},
} as const;

async function handleGenerateVisual(args: Record<string, unknown>): Promise<string> {
	if (!NAPKIN_API_TOKEN) {
		throw new McpError(
			ErrorCode.InvalidRequest,
			"NAPKIN_API_TOKEN environment variable is not set. " +
				"Add it to the mcpServers env config in ~/.claude/settings.json."
		);
	}

	const content = String(args.content ?? "").trim();
	if (!content) throw new McpError(ErrorCode.InvalidParams, "content is required and cannot be empty.");

	const format = (args.format as "svg" | "png" | "ppt") ?? "svg";

	const body: NapkinRequestBody = {
		format,
		content,
		language: String(args.language ?? "en-US"),
		color_mode: (args.color_mode as NapkinRequestBody["color_mode"]) ?? "light",
		orientation: (args.orientation as NapkinRequestBody["orientation"]) ?? "auto",
		number_of_visuals: Number(args.number_of_visuals ?? 1),
		transparent_background: Boolean(args.transparent_background ?? false),
		text_extraction_mode:
			(args.text_extraction_mode as NapkinRequestBody["text_extraction_mode"]) ?? "auto",
	};

	const context = String(args.context ?? "").trim();
	if (context) body.context = context;

	const styleId = String(args.style_id ?? "").trim();
	if (styleId) body.style_id = styleId;

	const visualQuery = String(args.visual_query ?? "").trim();
	if (visualQuery) body.visual_query = visualQuery;

	// Step 1 — submit
	let response = await apiCreateVisual(NAPKIN_API_TOKEN, body);

	// Step 2 — poll
	const maxAttempts = 40;
	let attempts = 0;
	while (response.status === "pending" && attempts < maxAttempts) {
		attempts++;
		await sleep(3000);
		response = await apiGetStatus(NAPKIN_API_TOKEN, response.id);
	}

	if (response.status === "pending") {
		throw new McpError(ErrorCode.InternalError, "Timed out waiting for Napkin to finish processing.");
	}
	if (response.status === "failed") {
		throw new McpError(
			ErrorCode.InternalError,
			response.error?.message ?? "Visual generation failed."
		);
	}

	const files = response.generated_files ?? [];
	if (files.length === 0) {
		throw new McpError(ErrorCode.InternalError, "No files were generated.");
	}

	// Step 3 — download + save
	const outputDir = path.join(VAULT_PATH, ATTACHMENT_FOLDER);
	ensureOutputDir(outputDir);

	const ts = Date.now();
	const savedNames: string[] = [];

	for (let i = 0; i < files.length; i++) {
		const filename = `napkin-${ts}-${i + 1}.${format}`;
		const data = await apiDownloadFile(NAPKIN_API_TOKEN, files[i].url);
		const filePath = uniqueFilePath(outputDir, filename);
		fs.writeFileSync(filePath, data);
		savedNames.push(path.basename(filePath));
	}

	// Build response
	const embeds = savedNames.map((n) =>
		format === "ppt" ? `[[${n}]]` : `![[${n}]]`
	);

	const warnings =
		response.warnings?.length
			? "\n\nWarnings:\n" + response.warnings.map((w) => `- ${w.message}`).join("\n")
			: "";

	return (
		`Generated ${savedNames.length} visual(s) successfully.\n\n` +
		`**Obsidian embed code** (paste into your note):\n` +
		embeds.map((e) => `\`\`\`\n${e}\n\`\`\``).join("\n") +
		`\n\nSaved to: ${outputDir}/\n` +
		`Files: ${savedNames.join(", ")}` +
		warnings
	);
}

// ─── MCP Server ───────────────────────────────────────────────────────────────

const server = new Server(
	{ name: "napkin-ai", version: "1.0.0" },
	{ capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
	tools: [TOOL_SCHEMA],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
	const { name, arguments: args } = request.params;

	if (name !== "generate_napkin_visual") {
		throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
	}

	try {
		const result = await handleGenerateVisual((args ?? {}) as Record<string, unknown>);
		return { content: [{ type: "text", text: result }] };
	} catch (err) {
		if (err instanceof McpError) throw err;
		const msg = err instanceof Error ? err.message : String(err);
		throw new McpError(ErrorCode.InternalError, msg);
	}
});

const transport = new StdioServerTransport();
await server.connect(transport);
