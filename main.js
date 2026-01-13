"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// main.ts
var main_exports = {};
__export(main_exports, {
  default: () => FromBaseToSplitViewPlugin
});
module.exports = __toCommonJS(main_exports);
var import_obsidian = require("obsidian");
var DEFAULT_SETTINGS = {
  rightRatioText: "1/3",
  enableInBasesView: true,
  enableInEmbeddedBases: true,
  debug: false
};
function parseRightRatio(input) {
  const s = (input ?? "").trim();
  if (!s) return null;
  if (s.endsWith("%")) {
    const n = Number(s.slice(0, -1).trim());
    if (!Number.isFinite(n) || n <= 0 || n >= 100) return null;
    return { leftFlex: 100 - n, rightFlex: n };
  }
  const fracMatch = s.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (fracMatch) {
    const a = Number(fracMatch[1]);
    const b = Number(fracMatch[2]);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) return null;
    if (a <= 0 || a >= b) return null;
    const rightFlex = a;
    const leftFlex = b - a;
    if (leftFlex <= 0) return null;
    return { leftFlex, rightFlex };
  }
  const dec = Number(s);
  if (Number.isFinite(dec)) {
    if (dec <= 0 || dec >= 1) return null;
    const rightFlex = Math.round(dec * 1e3);
    const leftFlex = 1e3 - rightFlex;
    if (rightFlex <= 0 || leftFlex <= 0) return null;
    return { leftFlex, rightFlex };
  }
  return null;
}
function closestLeafType(el) {
  const leafContent = el.closest(".workspace-leaf-content");
  return leafContent?.getAttribute("data-type") ?? null;
}
function isInsideEmbeddedBases(el) {
  const candidates = [
    '[data-type="bases"]',
    ".bases",
    ".bases-view",
    ".base-view",
    ".bases-embed",
    ".base-embed",
    '[class*="bases"]',
    '[class*="base"]'
  ];
  const mdRoot = el.closest(".markdown-preview-view") || el.closest(".markdown-source-view") || el.closest(".cm-editor") || el.closest(".cm-content");
  if (!mdRoot) return false;
  for (const sel of candidates) {
    const hit = el.closest(sel);
    if (hit && mdRoot.contains(hit)) return true;
  }
  return false;
}
var FromBaseToSplitViewSettingTab = class extends import_obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "From Base to Split View" });
    containerEl.createEl("div", {
      text: "Examples: 1/3 (right 33%), 1/4, 2/5, 33%, 0.33"
    }).style.opacity = "0.8";
    let errorEl = null;
    new import_obsidian.Setting(containerEl).setName("Right pane ratio").setDesc("Right pane size. Supported: 1/3, 33%, 0.33 (0 < right < 1).").addText((text) => {
      text.setPlaceholder("1/3").setValue(this.plugin.settings.rightRatioText).onChange(async (value) => {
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
    new import_obsidian.Setting(containerEl).setName("Enable in Bases view").setDesc("Open links in a contextual split when clicking inside the Bases view.").addToggle(
      (toggle) => toggle.setValue(this.plugin.settings.enableInBasesView).onChange(async (value) => {
        this.plugin.settings.enableInBasesView = value;
        await this.plugin.saveSettings();
      })
    );
    new import_obsidian.Setting(containerEl).setName("Enable in embedded Bases").setDesc("Open links in a contextual split when clicking inside embedded Bases in Markdown notes.").addToggle(
      (toggle) => toggle.setValue(this.plugin.settings.enableInEmbeddedBases).onChange(async (value) => {
        this.plugin.settings.enableInEmbeddedBases = value;
        await this.plugin.saveSettings();
      })
    );
    new import_obsidian.Setting(containerEl).setName("Debug logging").setDesc("Enable verbose console logging for troubleshooting.").addToggle(
      (toggle) => toggle.setValue(this.plugin.settings.debug).onChange(async (value) => {
        this.plugin.settings.debug = value;
        await this.plugin.saveSettings();
      })
    );
  }
};
var FromBaseToSplitViewPlugin = class extends import_obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.previewLeaf = null;
    this.currentSourceLeaf = null;
    this.currentSourceKey = null;
    // Memory: sourceKey -> last preview file path
    this.lastPreviewBySource = /* @__PURE__ */ new Map();
  }
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.addSettingTab(new FromBaseToSplitViewSettingTab(this.app, this));
    this.log("loaded");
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
    const onDocClick = async (evt) => {
      const target = evt.target;
      if (!target) return;
      const linkEl = target.closest("a.internal-link") ?? target.closest("span.internal-link") ?? target.closest(".internal-link");
      if (!linkEl) return;
      const leafType = closestLeafType(target);
      const inBasesLeaf = this.settings.enableInBasesView && !!target.closest('.workspace-leaf-content[data-type="bases"]');
      const inEmbeddedBases = this.settings.enableInEmbeddedBases && leafType === "markdown" && isInsideEmbeddedBases(target);
      if (!inBasesLeaf && !inEmbeddedBases) return;
      const a = linkEl.closest("a");
      const raw = a?.getAttribute("href") ?? linkEl.getAttribute("data-href") ?? linkEl.dataset?.href ?? linkEl.dataset?.path ?? linkEl.textContent?.trim();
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
  log(message, data) {
    if (!this.settings?.debug) return;
    if (data !== void 0) console.log(`[FBTSV] ${message}`, data);
    else console.log(`[FBTSV] ${message}`);
  }
  /* =======================
     Source identification
  ======================= */
  identifySourceFromLeaf(leaf) {
    if (!leaf) return { isSource: false, sourceKey: "" };
    const type = leaf.view.getViewType?.();
    if (type === "bases") {
      return { isSource: true, sourceKey: "bases::main" };
    }
    if (type === "markdown") {
      const file = leaf.view?.file;
      if (file?.path) return { isSource: true, sourceKey: file.path };
    }
    return { isSource: false, sourceKey: "" };
  }
  /* =======================
     File resolution
  ======================= */
  resolveToFile(raw) {
    let path = raw;
    try {
      path = decodeURIComponent(path);
    } catch {
    }
    path = path.replaceAll("\\", "/");
    const hash = path.indexOf("#");
    if (hash >= 0) path = path.slice(0, hash);
    const abs = this.app.vault.getAbstractFileByPath(path);
    if (abs instanceof import_obsidian.TFile) return abs;
    return this.app.metadataCache.getFirstLinkpathDest(path, "");
  }
  /* =======================
     Preview leaf
  ======================= */
  getOrCreatePreviewLeaf() {
    if (!this.previewLeaf || !this.previewLeaf.containerEl?.isConnected) {
      const ws = this.app.workspace;
      let leaf = null;
      try {
        leaf = ws.getLeaf?.("split", "vertical");
      } catch {
      }
      if (!leaf) {
        try {
          leaf = ws.getLeaf?.("split");
        } catch {
        }
      }
      if (!leaf) {
        const active = this.app.workspace.getMostRecentLeaf();
        try {
          leaf = active?.split?.("vertical");
        } catch {
        }
      }
      this.previewLeaf = leaf ?? null;
      this.log("previewLeaf created", this.previewLeaf);
    }
    return this.previewLeaf;
  }
  async openPreviewForSource(path, reason) {
    if (!this.currentSourceLeaf || !this.currentSourceKey) return;
    const file = this.resolveToFile(path);
    if (!file) return;
    const leaf = this.getOrCreatePreviewLeaf();
    if (!leaf) return;
    this.log("open preview", { reason, file: file.path });
    await leaf.openFile(file, { active: false });
    this.applySplitRatio(this.currentSourceLeaf.containerEl, leaf.containerEl);
  }
  closePreview(reason) {
    if (!this.previewLeaf) return;
    this.log("close preview", reason);
    try {
      this.previewLeaf.detach?.();
    } catch {
    }
    this.previewLeaf = null;
  }
  /* =======================
     Ratio application (robust)
  ======================= */
  applySplitRatio(sourceLeafEl, previewLeafEl) {
    const parsed = parseRightRatio(this.settings.rightRatioText);
    if (!parsed) {
      this.log("ratio invalid; cannot apply", this.settings.rightRatioText);
      return;
    }
    const { leftFlex, rightFlex } = parsed;
    this.log("applySplitRatio", {
      input: this.settings.rightRatioText,
      leftFlex,
      rightFlex
    });
    const parents = (el) => {
      const arr = [];
      let cur = el;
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
    const sourceItem = sourceLeafEl.parentElement ?? sourceLeafEl;
    const previewItem = previewLeafEl.parentElement ?? previewLeafEl;
    if (sourceItem.parentElement && sourceItem.parentElement === previewItem.parentElement) {
      sourceItem.style.flex = `${leftFlex} 1 0`;
      previewItem.style.flex = `${rightFlex} 1 0`;
      this.log("ratio applied (item siblings)");
      return;
    }
    const findChildUnder = (ancestor, leaf) => {
      let cur = leaf;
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
    sourceLeafEl.style.flex = `${leftFlex} 1 0`;
    previewLeafEl.style.flex = `${rightFlex} 1 0`;
    this.log("ratio applied (fallback leaf-level)");
  }
};
