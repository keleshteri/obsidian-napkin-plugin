import {
	App,
	Editor,
	MarkdownView,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	normalizePath,
	requestUrl,
} from "obsidian";

// ─── Types ───────────────────────────────────────────────────────────────────

interface NapkinSettings {
	apiToken: string;
	defaultFormat: "svg" | "png" | "ppt";
	defaultStyleId: string;
	defaultColorMode: "light" | "dark" | "both";
	defaultLanguage: string;
	defaultOrientation: "auto" | "horizontal" | "vertical" | "square";
	defaultNumberOfVisuals: number;
	defaultVisualQuery: string;
	attachmentFolder: string;
	pollIntervalMs: number;
	maxPollAttempts: number;
}

const DEFAULT_SETTINGS: NapkinSettings = {
	apiToken: "",
	defaultFormat: "svg",
	defaultStyleId: "",
	defaultColorMode: "light",
	defaultLanguage: "en-US",
	defaultOrientation: "auto",
	defaultNumberOfVisuals: 1,
	defaultVisualQuery: "",
	attachmentFolder: "napkin-visuals",
	pollIntervalMs: 3000,
	maxPollAttempts: 40,
};

const NAPKIN_STYLES: { id: string; name: string }[] = [
	{ id: "", name: "Default (Auto)" },
	{ id: "CDQPRVVJCSTPRBBCD5Q6AWR", name: "Vibrant Strokes (Colorful)" },
	{ id: "CDQPRVVJCSTPRBBKDXK78", name: "Glowful Breeze (Colorful)" },
	{ id: "CDQPRVVJCSTPRBB6DHGQ8", name: "Bold Canvas (Colorful)" },
	{ id: "CDQPRVVJCSTPRBB6D5P6RSB4", name: "Radiant Blocks (Colorful)" },
	{ id: "CDQPRVVJCSTPRBB7E9GP8TB5DST0", name: "Pragmatic Shades (Colorful)" },
	{ id: "CDGQ6XB1DGPQ6VV6EG", name: "Carefree Mist (Casual)" },
	{ id: "CDGQ6XB1DGPPCTBCDHJP8", name: "Lively Layers (Casual)" },
	{ id: "D1GPWS1DCDQPRVVJCSTPR", name: "Artistic Flair (Hand-drawn)" },
	{ id: "D1GPWS1DDHMPWSBK", name: "Sketch Notes (Hand-drawn)" },
	{ id: "CSQQ4VB1DGPP4V31CDNJTVKFBXK6JV3C", name: "Elegant Outline (Formal)" },
	{ id: "CSQQ4VB1DGPPRTB7D1T0", name: "Subtle Accent (Formal)" },
	{ id: "CSQQ4VB1DGPQ6TBECXP6ABB3DXP6YWG", name: "Monochrome Pro (Formal)" },
	{ id: "CSQQ4VB1DGPPTVVEDXHPGWKFDNJJTSKCC5T0", name: "Corporate Clean (Formal)" },
	{ id: "DNQPWVV3D1S6YVB55NK6RRBM", name: "Minimal Contrast (Monochrome)" },
	{ id: "CXS62Y9DCSQP6XBK", name: "Silver Beam (Monochrome)" },
];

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

interface GenerateOptions {
	content: string;
	context: string;
	format: "svg" | "png" | "ppt";
	styleId: string;
	visualQuery: string;
	colorMode: "light" | "dark" | "both";
	orientation: "auto" | "horizontal" | "vertical" | "square";
	numberOfVisuals: number;
	transparentBackground: boolean;
	textExtractionMode: "auto" | "rewrite" | "preserve";
}

// ─── API helpers ─────────────────────────────────────────────────────────────

const API_BASE = "https://api.napkin.ai/v1";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function apiCreateVisual(
	token: string,
	body: NapkinRequestBody
): Promise<NapkinStatusResponse> {
	const res = await requestUrl({
		url: `${API_BASE}/visual`,
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify(body),
		throw: false,
	});

	if (res.status === 401) throw new Error("Invalid API token. Check your token in plugin settings.");
	if (res.status === 429) {
		const d = res.json;
		throw new Error(`Rate limit exceeded. Retry in ${d?.retry_after ?? "a few"} seconds.`);
	}
	if (res.status >= 400) {
		const d = res.json;
		throw new Error(d?.message ?? `API error ${res.status}`);
	}

	return res.json as NapkinStatusResponse;
}

async function apiGetStatus(token: string, id: string): Promise<NapkinStatusResponse> {
	const res = await requestUrl({
		url: `${API_BASE}/visual/${id}/status`,
		method: "GET",
		headers: {
			Accept: "application/json",
			Authorization: `Bearer ${token}`,
		},
		throw: false,
	});

	if (res.status >= 400) {
		const d = res.json;
		throw new Error(d?.message ?? `Status check failed: ${res.status}`);
	}

	return res.json as NapkinStatusResponse;
}

async function apiDownloadFile(token: string, url: string): Promise<ArrayBuffer> {
	const res = await requestUrl({
		url,
		method: "GET",
		headers: { Authorization: `Bearer ${token}` },
		throw: false,
	});

	if (res.status >= 400) throw new Error(`Download failed: ${res.status}`);

	return res.arrayBuffer;
}

// ─── Plugin ───────────────────────────────────────────────────────────────────

export default class NapkinPlugin extends Plugin {
	settings: NapkinSettings;

	async onload() {
		await this.loadSettings();

		this.addCommand({
			id: "generate-visual-from-selection",
			name: "Generate visual from selection",
			editorCallback: (editor: Editor, _view: MarkdownView) => {
				const sel = editor.getSelection();
				if (!sel.trim()) {
					new Notice("Select some text first.");
					return;
				}
				new NapkinGenerateModal(this.app, this, sel, editor).open();
			},
		});

		this.addCommand({
			id: "generate-visual-from-paragraph",
			name: "Generate visual from current paragraph",
			editorCallback: (editor: Editor, _view: MarkdownView) => {
				const cursor = editor.getCursor();
				const lines = editor.getValue().split("\n");
				let start = cursor.line;
				let end = cursor.line;
				while (start > 0 && lines[start - 1].trim() !== "") start--;
				while (end < lines.length - 1 && lines[end + 1].trim() !== "") end++;
				const para = lines.slice(start, end + 1).join("\n").trim();
				if (!para) {
					new Notice("No text found in current paragraph.");
					return;
				}
				new NapkinGenerateModal(this.app, this, para, editor).open();
			},
		});

		this.addCommand({
			id: "generate-visual-from-note",
			name: "Generate visual from entire note",
			editorCallback: (editor: Editor, _view: MarkdownView) => {
				const content = editor.getValue().trim();
				if (!content) {
					new Notice("Note is empty.");
					return;
				}
				new NapkinGenerateModal(this.app, this, content, editor).open();
			},
		});

		this.addSettingTab(new NapkinSettingTab(this.app, this));
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	async ensureAttachmentFolder(): Promise<string> {
		const folder = normalizePath(this.settings.attachmentFolder);
		if (!(await this.app.vault.adapter.exists(folder))) {
			await this.app.vault.createFolder(folder);
		}
		return folder;
	}

	async saveVisualFile(folder: string, name: string, data: ArrayBuffer): Promise<TFile> {
		const ext = name.split(".").pop() ?? "";
		const base = name.slice(0, -(ext.length + 1));
		let path = normalizePath(`${folder}/${name}`);
		let i = 1;
		while (await this.app.vault.adapter.exists(path)) {
			path = normalizePath(`${folder}/${base}-${i}.${ext}`);
			i++;
		}
		return this.app.vault.createBinary(path, data);
	}
}

// ─── Generate Modal ───────────────────────────────────────────────────────────

class NapkinGenerateModal extends Modal {
	private plugin: NapkinPlugin;
	private editor: Editor;
	private opts: GenerateOptions;
	private statusEl!: HTMLElement;
	private generateBtn!: HTMLButtonElement;
	private cancelled = false;

	constructor(app: App, plugin: NapkinPlugin, content: string, editor: Editor) {
		super(app);
		this.plugin = plugin;
		this.editor = editor;
		this.opts = {
			content,
			context: "",
			format: plugin.settings.defaultFormat,
			styleId: plugin.settings.defaultStyleId,
			visualQuery: plugin.settings.defaultVisualQuery,
			colorMode: plugin.settings.defaultColorMode,
			orientation: plugin.settings.defaultOrientation,
			numberOfVisuals: plugin.settings.defaultNumberOfVisuals,
			transparentBackground: false,
			textExtractionMode: "auto",
		};
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("napkin-modal");
		contentEl.createEl("h2", { text: "Generate Napkin Visual" });

		// Content
		new Setting(contentEl)
			.setName("Content")
			.setDesc("Text to visualize")
			.addTextArea((ta) => {
				ta.setValue(this.opts.content).onChange((v) => (this.opts.content = v));
				ta.inputEl.rows = 5;
				ta.inputEl.addClass("napkin-textarea");
			});

		// Context
		new Setting(contentEl)
			.setName("Context")
			.setDesc("Additional background context (not shown in the visual)")
			.addTextArea((ta) => {
				ta.setValue(this.opts.context).onChange((v) => (this.opts.context = v));
				ta.inputEl.rows = 2;
				ta.inputEl.addClass("napkin-textarea");
			});

		// Format
		new Setting(contentEl).setName("Format").addDropdown((dd) => {
			dd.addOption("svg", "SVG (vector, recommended)");
			dd.addOption("png", "PNG (raster)");
			dd.addOption("ppt", "PPT (PowerPoint)");
			dd.setValue(this.opts.format);
			dd.onChange((v) => (this.opts.format = v as GenerateOptions["format"]));
		});

		// Style
		new Setting(contentEl).setName("Style").addDropdown((dd) => {
			for (const s of NAPKIN_STYLES) dd.addOption(s.id, s.name);
			dd.setValue(this.opts.styleId);
			dd.onChange((v) => (this.opts.styleId = v));
		});

		// Visual type query
		new Setting(contentEl)
			.setName("Visual type")
			.setDesc('e.g. "mindmap", "flowchart", "timeline" — leave blank for auto')
			.addText((t) => {
				t.setPlaceholder("auto-select")
					.setValue(this.opts.visualQuery)
					.onChange((v) => (this.opts.visualQuery = v));
			});

		// Color mode
		new Setting(contentEl).setName("Color mode").addDropdown((dd) => {
			dd.addOption("light", "Light");
			dd.addOption("dark", "Dark");
			dd.addOption("both", "Both (light + dark)");
			dd.setValue(this.opts.colorMode);
			dd.onChange((v) => (this.opts.colorMode = v as GenerateOptions["colorMode"]));
		});

		// Orientation
		new Setting(contentEl).setName("Orientation").addDropdown((dd) => {
			dd.addOption("auto", "Auto");
			dd.addOption("horizontal", "Horizontal");
			dd.addOption("vertical", "Vertical");
			dd.addOption("square", "Square");
			dd.setValue(this.opts.orientation);
			dd.onChange((v) => (this.opts.orientation = v as GenerateOptions["orientation"]));
		});

		// Number of visuals
		new Setting(contentEl)
			.setName("Number of visuals")
			.setDesc("1–4 layout variations")
			.addSlider((sl) => {
				sl.setLimits(1, 4, 1)
					.setValue(this.opts.numberOfVisuals)
					.setDynamicTooltip()
					.onChange((v) => (this.opts.numberOfVisuals = v));
			});

		// Transparent background
		new Setting(contentEl).setName("Transparent background").addToggle((t) => {
			t.setValue(this.opts.transparentBackground).onChange(
				(v) => (this.opts.transparentBackground = v)
			);
		});

		// Text extraction mode
		new Setting(contentEl)
			.setName("Text extraction mode")
			.addDropdown((dd) => {
				dd.addOption("auto", "Auto");
				dd.addOption("rewrite", "Rewrite (optimize text)");
				dd.addOption("preserve", "Preserve (keep original)");
				dd.setValue(this.opts.textExtractionMode);
				dd.onChange(
					(v) => (this.opts.textExtractionMode = v as GenerateOptions["textExtractionMode"])
				);
			});

		// Status area
		this.statusEl = contentEl.createDiv({ cls: "napkin-status" });

		// Buttons
		const btnRow = contentEl.createDiv({ cls: "napkin-btn-row" });

		const cancelBtn = btnRow.createEl("button", { text: "Cancel" });
		cancelBtn.addEventListener("click", () => {
			this.cancelled = true;
			this.close();
		});

		this.generateBtn = btnRow.createEl("button", {
			text: "Generate",
			cls: "mod-cta",
		});
		this.generateBtn.addEventListener("click", () => this.run());
	}

	onClose() {
		this.cancelled = true;
		this.contentEl.empty();
	}

	private setStatus(text: string, isError = false) {
		this.statusEl.setText(text);
		this.statusEl.toggleClass("napkin-status--error", isError);
		this.statusEl.toggleClass("napkin-status--active", !isError && text.length > 0);
	}

	private async run() {
		const { settings } = this.plugin;

		if (!settings.apiToken) {
			this.setStatus("No API token set. Add it in plugin settings.", true);
			return;
		}
		if (!this.opts.content.trim()) {
			this.setStatus("Content cannot be empty.", true);
			return;
		}

		this.generateBtn.disabled = true;
		this.cancelled = false;

		try {
			const body: NapkinRequestBody = {
				format: this.opts.format,
				content: this.opts.content.trim(),
				language: settings.defaultLanguage,
				color_mode: this.opts.colorMode,
				orientation: this.opts.orientation,
				number_of_visuals: this.opts.numberOfVisuals,
				transparent_background: this.opts.transparentBackground,
				text_extraction_mode: this.opts.textExtractionMode,
			};

			if (this.opts.context.trim()) body.context = this.opts.context.trim();
			if (this.opts.styleId) body.style_id = this.opts.styleId;
			if (this.opts.visualQuery.trim()) body.visual_query = this.opts.visualQuery.trim();

			// Step 1 — submit
			this.setStatus("Submitting visual request…");
			let response = await apiCreateVisual(settings.apiToken, body);
			if (this.cancelled) return;

			// Step 2 — poll
			let attempts = 0;
			while (response.status === "pending" && attempts < settings.maxPollAttempts) {
				attempts++;
				this.setStatus(`Processing… (${attempts}/${settings.maxPollAttempts})`);
				await sleep(settings.pollIntervalMs);
				if (this.cancelled) return;
				response = await apiGetStatus(settings.apiToken, response.id);
				if (this.cancelled) return;
			}

			if (response.status === "pending") {
				this.setStatus("Timed out. The request may still complete — check back later.", true);
				this.generateBtn.disabled = false;
				return;
			}

			if (response.status === "failed") {
				this.setStatus(response.error?.message ?? "Generation failed.", true);
				this.generateBtn.disabled = false;
				return;
			}

			const files = response.generated_files ?? [];
			if (files.length === 0) {
				this.setStatus("No files were generated.", true);
				this.generateBtn.disabled = false;
				return;
			}

			// Step 3 — download + save
			this.setStatus(`Downloading ${files.length} file(s)…`);
			const folder = await this.plugin.ensureAttachmentFolder();
			const ts = Date.now();
			const savedFiles: TFile[] = [];

			for (let i = 0; i < files.length; i++) {
				if (this.cancelled) return;
				const filename = `napkin-${ts}-${i + 1}.${this.opts.format}`;
				const data = await apiDownloadFile(settings.apiToken, files[i].url);
				const saved = await this.plugin.saveVisualFile(folder, filename, data);
				savedFiles.push(saved);
			}

			// Step 4 — insert embeds at cursor
			const embeds = savedFiles.map((f) =>
				this.opts.format === "ppt" ? `[[${f.name}]]` : `![[${f.name}]]`
			);
			const insertText = "\n" + embeds.join("\n") + "\n";
			const cursor = this.editor.getCursor("to");
			this.editor.replaceRange(insertText, cursor);

			// Show any API warnings
			if (response.warnings?.length) {
				const msg = response.warnings.map((w) => w.message).join(" | ");
				new Notice(`Napkin warning: ${msg}`, 8000);
			}

			new Notice(`Generated ${savedFiles.length} visual(s)!`);
			this.close();
		} catch (err) {
			if (!this.cancelled) {
				const msg = err instanceof Error ? err.message : String(err);
				this.setStatus(`Error: ${msg}`, true);
				this.generateBtn.disabled = false;
			}
		}
	}
}

// ─── Settings Tab ─────────────────────────────────────────────────────────────

class NapkinSettingTab extends PluginSettingTab {
	plugin: NapkinPlugin;

	constructor(app: App, plugin: NapkinPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl("h2", { text: "Napkin AI Visuals" });

		// API token
		new Setting(containerEl)
			.setName("API token")
			.setDesc(
				"Get your token from app.napkin.ai → Account Settings → Developers tab"
			)
			.addText((t) => {
				t.setPlaceholder("Paste your Bearer token here")
					.setValue(this.plugin.settings.apiToken)
					.onChange(async (v) => {
						this.plugin.settings.apiToken = v.trim();
						await this.plugin.saveSettings();
					});
				t.inputEl.type = "password";
				t.inputEl.style.width = "100%";
			});

		// Default format
		new Setting(containerEl)
			.setName("Default format")
			.addDropdown((dd) => {
				dd.addOption("svg", "SVG (vector, recommended)");
				dd.addOption("png", "PNG (raster)");
				dd.addOption("ppt", "PPT (PowerPoint)");
				dd.setValue(this.plugin.settings.defaultFormat);
				dd.onChange(async (v) => {
					this.plugin.settings.defaultFormat = v as NapkinSettings["defaultFormat"];
					await this.plugin.saveSettings();
				});
			});

		// Default style
		new Setting(containerEl)
			.setName("Default style")
			.addDropdown((dd) => {
				for (const s of NAPKIN_STYLES) dd.addOption(s.id, s.name);
				dd.setValue(this.plugin.settings.defaultStyleId);
				dd.onChange(async (v) => {
					this.plugin.settings.defaultStyleId = v;
					await this.plugin.saveSettings();
				});
			});

		// Default color mode
		new Setting(containerEl)
			.setName("Default color mode")
			.addDropdown((dd) => {
				dd.addOption("light", "Light");
				dd.addOption("dark", "Dark");
				dd.addOption("both", "Both (light + dark)");
				dd.setValue(this.plugin.settings.defaultColorMode);
				dd.onChange(async (v) => {
					this.plugin.settings.defaultColorMode = v as NapkinSettings["defaultColorMode"];
					await this.plugin.saveSettings();
				});
			});

		// Language
		new Setting(containerEl)
			.setName("Language")
			.setDesc("BCP 47 tag — e.g. en-US, fr-FR, ja-JP, de-DE")
			.addText((t) => {
				t.setPlaceholder("en-US")
					.setValue(this.plugin.settings.defaultLanguage)
					.onChange(async (v) => {
						this.plugin.settings.defaultLanguage = v.trim() || "en-US";
						await this.plugin.saveSettings();
					});
			});

		// Default orientation
		new Setting(containerEl)
			.setName("Default orientation")
			.addDropdown((dd) => {
				dd.addOption("auto", "Auto");
				dd.addOption("horizontal", "Horizontal");
				dd.addOption("vertical", "Vertical");
				dd.addOption("square", "Square");
				dd.setValue(this.plugin.settings.defaultOrientation);
				dd.onChange(async (v) => {
					this.plugin.settings.defaultOrientation = v as NapkinSettings["defaultOrientation"];
					await this.plugin.saveSettings();
				});
			});

		// Default number of visuals
		new Setting(containerEl)
			.setName("Default number of visuals")
			.setDesc("1–4 layout variations per request")
			.addSlider((sl) => {
				sl.setLimits(1, 4, 1)
					.setValue(this.plugin.settings.defaultNumberOfVisuals)
					.setDynamicTooltip()
					.onChange(async (v) => {
						this.plugin.settings.defaultNumberOfVisuals = v;
						await this.plugin.saveSettings();
					});
			});

		// Default visual query
		new Setting(containerEl)
			.setName("Default visual type")
			.setDesc('e.g. "mindmap", "flowchart", "timeline" — leave empty for auto-select')
			.addText((t) => {
				t.setPlaceholder("auto-select")
					.setValue(this.plugin.settings.defaultVisualQuery)
					.onChange(async (v) => {
						this.plugin.settings.defaultVisualQuery = v.trim();
						await this.plugin.saveSettings();
					});
			});

		// Attachment folder
		new Setting(containerEl)
			.setName("Attachment folder")
			.setDesc("Vault folder where generated visuals are saved")
			.addText((t) => {
				t.setPlaceholder("napkin-visuals")
					.setValue(this.plugin.settings.attachmentFolder)
					.onChange(async (v) => {
						this.plugin.settings.attachmentFolder = v.trim() || "napkin-visuals";
						await this.plugin.saveSettings();
					});
			});

		// Poll interval
		new Setting(containerEl)
			.setName("Poll interval (ms)")
			.setDesc("How often to check generation status — minimum 500 ms")
			.addText((t) => {
				t.setPlaceholder("3000")
					.setValue(String(this.plugin.settings.pollIntervalMs))
					.onChange(async (v) => {
						const n = parseInt(v);
						if (!isNaN(n) && n >= 500) {
							this.plugin.settings.pollIntervalMs = n;
							await this.plugin.saveSettings();
						}
					});
			});

		// Max poll attempts
		new Setting(containerEl)
			.setName("Max poll attempts")
			.setDesc(
				"Give up after this many status checks (default 40 × 3 s = 2 min)"
			)
			.addText((t) => {
				t.setPlaceholder("40")
					.setValue(String(this.plugin.settings.maxPollAttempts))
					.onChange(async (v) => {
						const n = parseInt(v);
						if (!isNaN(n) && n >= 1) {
							this.plugin.settings.maxPollAttempts = n;
							await this.plugin.saveSettings();
						}
					});
			});
	}
}
