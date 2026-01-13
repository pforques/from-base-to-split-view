import {
  App,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  WorkspaceLeaf,
} from "obsidian";

/* =======================
   Settings
======================= */

interface FromBaseToSplitViewSettings {
  /** Right pane ratio (examples: "1/3", "33%", "0.33"). */
  rightRatioText: string;
  /** Enable behavior inside the dedicated Bases view. */
  enableInBasesView: boolean;
  /** Enable behavior inside Bases embedded in Markdown notes. */
  enableInEmbeddedBases: boolean;
  /** Enable debug logs. */
  debug: boolean;
}

const DEFAULT_SETTINGS: FromBaseToSplitViewSettings = {
  rightRatioText: "1/3",
  enableInBasesView: true,
  enableInEmbeddedBases: true,
  debug: false,
};

type ParsedRatio = { leftFlex: number; rightFlex: number } | null;

function parseRightRatio(input: string): ParsedRatio {
  const s = (input ?? "").trim();
  if (!s) return null;

  // Supported formats:
  // - "1/3" => right = 1, total = 3 => left = 2
  // - "2/5" => right = 2, total = 5 => left = 3
  // - "33%" => right = 33, left = 67
  // - "0.33" => right ≈ 0.33 (scaled to /1000)

  // Percent
  if (s.endsWith("%")) {
    const n = Number(s.slice(0, -1).trim());
    if (!Number.isFinite(n) || n <= 0 || n >= 100) return null;
    return { leftFlex: 100 - n, rightFlex: n };
  }

  // Fraction a/b
  const fracMatch = s.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (fracMatch) {
    const a = Number(fracMatch[1]); // right part
    const b = Number(fracMatch[2]); // total
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) return null;
    if (a <= 0 || a >= b) return null;

    const rightFlex = a;
    const leftFlex = b - a;
    if (leftFlex <= 0) return null;
    return { leftFlex, rightFlex };
  }

  // Decimal (0 < x < 1)
  const dec = Number(s);
  if (Number.isFinite(dec)) {
    if (dec <= 0 || dec >= 1) return null;
    const rightFlex = Math.round(dec * 1000);
    const leftFlex = 1000 - rightFlex;
    if (rightFlex <= 0 || leftFlex <= 0) return null;
    return { leftFlex, rightFlex };
  }

  return null;
}

/* =======================
   Helpers
======================= */

function closestLeafType(el: HTMLElement): string | null {
  const leafContent = el.closest(".workspace-leaf-content") as HTMLElement | null;
  return leafContent?.getAttribute("data-type") ?? null;
}

function isInsideEmbeddedBases(el: HTMLElement): boolean {
  // Heuristics: embedded Bases often use wrappers with "base"/"bases" classes or data-*.
  const candidates = [
    '[data-type="bases"]',
    ".bases",
    ".bases-view",
    ".base-view",
    ".bases-embed",
    ".base-embed",
    '[class*="bases"]',
    '[class*="base"]',
  ];

  // Restrict to Markdown content to reduce false positives.
  const mdRoot =
    el.closest(".markdown-preview-view") ||
    el.closest(".markdown-source-view") ||
    el.closest(".cm-editor") ||
    el.closest(".cm-content");

  if (!mdRoot) return false;

  for (const sel of candidates) {
    const hit = el.closest(sel);
    if (hit && mdRoot.contains(hit)) return true;
  }
  return false;
}

/* =======================
   Settings tab
======================= */

class FromBaseToSplitViewSettingTab extends PluginSettingTab {
  plugin: FromBaseToSplitViewPlugin;

  constructor(app: App, plugin: FromBaseToSplitViewPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "From Base to Split View" });

    containerEl.createEl("div", {
      text: "Examples: 1/3 (right 33%), 1/4, 2/5, 33%, 0.33",
    }).style.opacity = "0.8";

    let errorEl: HTMLElement | null = null;

    new Setting(containerEl)
      .setName("Right pane ratio")
      .setDesc("Right pane size. Supported: 1/3, 33%, 0.33 (0 < right < 1).")
      .addText((text) => {
        text
          .setPlaceholder("1/3")
          .setValue(this.plugin.settings.rightRatioText)
          .onChange(async (value) => {
            this.plugin.settings.rightRatioText = value;

            const parsed = parseRightRatio(value);
            if (!parsed) {
              if (!errorEl) {
                errorEl = containerEl.createEl("div");
                errorEl.style.color = "var(--text-accent)";
                errorEl.style.marginTop = "6px";
              }
              errorEl.setText(
                "Invalid ratio. Examples: 1/3, 1/4, 2/5, 33%, 0.33 (0 < right < 1)."
              );
            } else if (errorEl) {
              errorEl.setText("");
            }

            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Enable in Bases view")
      .setDesc("Open links in a contextual split when clicking inside the Bases view.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableInBasesView)
          .onChange(async (value) => {
            this.plugin.settings.enableInBasesView = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Enable in embedded Bases")
      .setDesc("Open links in a contextual split when clicking inside embedded Bases in Markdown notes.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableInEmbeddedBases)
          .onChange(async (value) => {
            this.plugin.settings.enableInEmbeddedBases = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Debug logging")
      .setDesc("Enable verbose console logging for troubleshooting.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.debug).onChange(async (value) => {
          this.plugin.settings.debug = value;
          await this.plugin.saveSettings();
        })
      );
  }
}

/* =======================
   Main plugin
======================= */

export default class FromBaseToSplitViewPlugin extends Plugin {
  settings: FromBaseToSplitViewSettings;

  private previewLeaf: WorkspaceLeaf | null = null;
  private currentSourceLeaf: WorkspaceLeaf | null = null;
  private currentSourceKey: string | null = null;

  // Memory: sourceKey -> last preview file path
  private lastPreviewBySource = new Map<string, string>();

  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.addSettingTab(new FromBaseToSplitViewSettingTab(this.app, this));

    this.log("loaded");

    // When leaving the source context, close the preview split.
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", async (leaf) => {
        if (!leaf) return;
        if (this.previewLeaf && leaf === this.previewLeaf) return;

        const { isSource, sourceKey } = this.identifySourceFromLeaf(leaf);
        this.log("active-leaf-change", { isSource, sourceKey });

        if (!isSource) {
          this.currentSourceLeaf = null;
          this.currentSourceKey = null;
          this.closePreview("left-source");
          return;
        }

        this.currentSourceLeaf = leaf;
        this.currentSourceKey = sourceKey;

        const remembered = this.lastPreviewBySource.get(sourceKey);
        if (remembered) {
          await this.openPreviewForSource(remembered, "restore");
        } else {
          this.closePreview("no-memory");
        }
      })
    );

    // Click on internal links inside Bases or embedded Bases => open + memorize.
    const onDocClick = async (evt: MouseEvent) => {
      const target = evt.target as HTMLElement | null;
      if (!target) return;

      const linkEl =
        (target.closest("a.internal-link") as HTMLElement | null) ??
        (target.closest("span.internal-link") as HTMLElement | null) ??
        (target.closest(".internal-link") as HTMLElement | null);

      if (!linkEl) return;

      const leafType = closestLeafType(target);

      const inBasesLeaf =
        this.settings.enableInBasesView &&
        !!target.closest('.workspace-leaf-content[data-type="bases"]');

      const inEmbeddedBases =
        this.settings.enableInEmbeddedBases &&
        leafType === "markdown" &&
        isInsideEmbeddedBases(target);

      if (!inBasesLeaf && !inEmbeddedBases) return;

      const a = linkEl.closest("a") as HTMLAnchorElement | null;
      const raw =
        a?.getAttribute("href") ??
        linkEl.getAttribute("data-href") ??
        (linkEl as any).dataset?.href ??
        (linkEl as any).dataset?.path ??
        linkEl.textContent?.trim();

      if (!raw || raw.startsWith("#")) return;

      evt.preventDefault();
      evt.stopPropagation();

      const sourceLeaf = this.app.workspace.getMostRecentLeaf();
      const { sourceKey } = this.identifySourceFromLeaf(sourceLeaf);
      this.currentSourceLeaf = sourceLeaf;
      this.currentSourceKey = sourceKey;

      const file = this.resolveToFile(raw);
      if (!file) return;

      this.lastPreviewBySource.set(sourceKey, file.path);
      this.log("memorize", { sourceKey, file: file.path });

      await this.openPreviewForSource(file.path, "click");
    };

    document.addEventListener("click", onDocClick, true);
    this.register(() => document.removeEventListener("click", onDocClick, true));
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  private log(message: string, data?: unknown) {
    if (!this.settings?.debug) return;
    if (data !== undefined) console.log(`[FBTSV] ${message}`, data);
    else console.log(`[FBTSV] ${message}`);
  }

  /* =======================
     Source identification
  ======================= */

  private identifySourceFromLeaf(leaf: WorkspaceLeaf | null): {
    isSource: boolean;
    sourceKey: string;
  } {
    if (!leaf) return { isSource: false, sourceKey: "" };

    const type = leaf.view.getViewType?.();

    if (type === "bases") {
      // If you want to distinguish multiple Bases views, this can be refined later.
      return { isSource: true, sourceKey: "bases::main" };
    }

    if (type === "markdown") {
      const file = (leaf.view as any)?.file as TFile | null;
      if (file?.path) return { isSource: true, sourceKey: file.path };
    }

    return { isSource: false, sourceKey: "" };
  }

  /* =======================
     File resolution
  ======================= */

  private resolveToFile(raw: string): TFile | null {
    let path = raw;
    try {
      path = decodeURIComponent(path);
    } catch {}
    path = path.replaceAll("\\", "/");

    const hash = path.indexOf("#");
    if (hash >= 0) path = path.slice(0, hash);

    const abs = this.app.vault.getAbstractFileByPath(path);
    if (abs instanceof TFile) return abs;

    return this.app.metadataCache.getFirstLinkpathDest(path, "");
  }

  /* =======================
     Preview leaf
  ======================= */

  private getOrCreatePreviewLeaf(): WorkspaceLeaf | null {
    if (!this.previewLeaf || !this.previewLeaf.containerEl?.isConnected) {
      const ws: any = this.app.workspace as any;

      let leaf: WorkspaceLeaf | null = null;
      try {
        leaf = ws.getLeaf?.("split", "vertical");
      } catch {}
      if (!leaf) {
        try {
          leaf = ws.getLeaf?.("split");
        } catch {}
      }
      if (!leaf) {
        const active = this.app.workspace.getMostRecentLeaf();
        try {
          leaf = (active as any)?.split?.("vertical");
        } catch {}
      }

      this.previewLeaf = leaf ?? null;
      this.log("previewLeaf created", this.previewLeaf);
    }
    return this.previewLeaf;
  }

  private async openPreviewForSource(path: string, reason: "click" | "restore") {
    if (!this.currentSourceLeaf || !this.currentSourceKey) return;

    const file = this.resolveToFile(path);
    if (!file) return;

    const leaf = this.getOrCreatePreviewLeaf();
    if (!leaf) return;

    this.log("open preview", { reason, file: file.path });

    await leaf.openFile(file, { active: false });

    this.applySplitRatio(this.currentSourceLeaf.containerEl, leaf.containerEl);
  }

  private closePreview(reason: string) {
    if (!this.previewLeaf) return;
    this.log("close preview", reason);

    try {
      (this.previewLeaf as any).detach?.();
    } catch {}

    this.previewLeaf = null;
  }

  /* =======================
     Ratio application (robust)
  ======================= */

  private applySplitRatio(sourceLeafEl: HTMLElement, previewLeafEl: HTMLElement) {
    const parsed = parseRightRatio(this.settings.rightRatioText);
    if (!parsed) {
      this.log("ratio invalid; cannot apply", this.settings.rightRatioText);
      return;
    }

    const { leftFlex, rightFlex } = parsed;
    this.log("applySplitRatio", {
      input: this.settings.rightRatioText,
      leftFlex,
      rightFlex,
    });

    const parents = (el: HTMLElement): HTMLElement[] => {
      const arr: HTMLElement[] = [];
      let cur: HTMLElement | null = el;
      while (cur) {
        arr.push(cur);
        cur = cur.parentElement;
      }
      return arr;
    };

    const sParents = parents(sourceLeafEl);
    const pParents = parents(previewLeafEl);
    const common = sParents.find((sp) => pParents.includes(sp)) ?? null;

    if (!common) {
      this.log("applySplitRatio: no common ancestor");
      return;
    }

    // 1) item-level siblings
    const sourceItem = sourceLeafEl.parentElement ?? sourceLeafEl;
    const previewItem = previewLeafEl.parentElement ?? previewLeafEl;

    if (sourceItem.parentElement && sourceItem.parentElement === previewItem.parentElement) {
      sourceItem.style.flex = `${leftFlex} 1 0`;
      previewItem.style.flex = `${rightFlex} 1 0`;
      this.log("ratio applied (item siblings)");
      return;
    }

    // 2) siblings under common
    const findChildUnder = (ancestor: HTMLElement, leaf: HTMLElement): HTMLElement | null => {
      let cur: HTMLElement | null = leaf;
      while (cur && cur.parentElement && cur.parentElement !== ancestor) {
        cur = cur.parentElement;
      }
      return cur?.parentElement === ancestor ? cur : null;
    };

    const sChild = findChildUnder(common, sourceLeafEl);
    const pChild = findChildUnder(common, previewLeafEl);

    if (sChild && pChild && sChild.parentElement === pChild.parentElement) {
      sChild.style.flex = `${leftFlex} 1 0`;
      pChild.style.flex = `${rightFlex} 1 0`;
      this.log("ratio applied (under common)");
      return;
    }

    // 3) fallback (sometimes works)
    sourceLeafEl.style.flex = `${leftFlex} 1 0`;
    previewLeafEl.style.flex = `${rightFlex} 1 0`;
    this.log("ratio applied (fallback leaf-level)");
  }
}
