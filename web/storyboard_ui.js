/**
 * 分镜提示词面板 —— 侧边栏 UI
 * 导入 / 粘贴分镜手册 → 解析成单元卡片 → 一键写入 ComfyUI 工作流
 */
import { api } from "../../scripts/api.js";
import {
  buildPrompt,
  checkAttachAgainstDoc,
  cloneTierDefaults,
  extractAssetCodes,
  extractUnitIds,
  findPictureEntry,
  matchVoiceEntry,
  parseAnyStoryboard,
  parseAssetNames,
  parseAttachManifest,
  parseBindingManifest,
  parseFrameName,
  parseSegmentManifest,
  parseVoiceDialoguePack,
  resolveAudioRefs,
  resolveBindingAssets,
  summarize,
} from "./storyboard_parser.js?v=20261226d";
import {
  applyUnitParams,
  autoDetectTargets,
  BRIDGE_BUILD,
  clearAudioSlotsFrom,
  clearFrameImage,
  clearKeyframeGuides,
  clearPictureSlotsFrom,
  clearReferenceSlot,
  clearVideoSlotsFrom,
  compareReferenceSlots,
  defaultReferenceTag,
  describeImageEntry,
  detectModelProfile,
  setLoadVideosEnabled,
  ensureH3Fps,
  ensureImageEntry,
  ensureReferenceAudio,
  ensureReferenceImage,
  ensureReferenceSlots,
  ensureReferenceVideo,
  ensureTaggedPicture,
  findH3PlanNode,
  findFrameInput,
  findImageEntry,
  findPromptEntry,
  findRuleBridge,
  findTaggedPictureNodes,
  getNodeById,
  getNodes,
  getPlanResolution,
  H3_MEGAPIXELS,
  hasReferenceConditioning,
  keyframeGuideSlots,
  listNodeOptions,
  pruneReferenceNodes,
  pruneIdleLoaders,
  purgeStrayReferenceImages,
  readH3Plan,
  readResolutionSettings,
  readRuleBridgeText,
  readSamplerSteps,
  readTransitionStep,
  referenceAudioSlots,
  referenceImageSlots,
  referenceVideoSlots,
  removeReferenceNodes,
  routeReferenceSlotsThroughBridge,
  setFightLoras,
  setNodeImage,
  setPlanResolution,
  setPromptText,
  setResolutionMegapixels,
  setSamplerSteps,
  setTransitionStep,
  taggedReferenceTargets,
  verifyKeyframeGuides,
  wireTaggedReferences,
  writeFrameImage,
  writeKeyframeGuide,
  writeH3Plan,
  writePlanPromptPrefix,
  writeRuleBridgeText,
  writeH3Shot,
  readH3RunName,
} from "./storyboard_bridge.js?v=20261226d";

const STORAGE_KEY = "comfy.storyboard.panel.v1";
const SETTINGS_REV = 3;
// 面板版本号以插件 __version__ 为准，打开面板时从 /storyboard/version 取；
// 下面的值只是后端接口不可用时（旧后端 / zip 安装）的占位
let PANEL_VERSION = `v0.53.87 · 接点 · ${BRIDGE_BUILD}`;
const DRAFT_STEPS = 6;
// 原生 Ref2V 没有 H3 计划节点，草稿靠降像素档：0.25MP 约等于 640×360
const DRAFT_MEGAPIXELS = 0.25;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 草稿队列拦截器：面板重建后指向最新的实例
let activeDraftPatcher = null;

const DEFAULT_SETTINGS = {
  mode: "zh+en+quality",
  quality: "",
  negative: "blurry, extra fingers, deformed face",
  syncNegative: false,
  seed: 42,
  randomSeed: false,
  cutout: false,
  cutoutBg: "#000000",
  dropCnSound: false,
  // 跨镜接续：把上一镜输出视频接到参考视频1（<Video 1>）
  continuityVideo: true,
  // 按分镜文字自动开关武打 LoRA：导演口径默认不用，需要时手动勾
  fightAuto: false,
  referenceRule: "",
  // 画质下拉后面手填的档位：空 = 用默认（草稿 6 步 / 0.25MP，成片按单元档位 / 1.5MP）
  stepsDraft: null,
  stepsFinal: null,
  mpDraft: null,
  mpFinal: null,
  // 本地素材服务（tools/local_share）：点「上传素材」时先把素材交给本机，再由服务器直拉
  localShareUrl: "http://127.0.0.1:53318",
  localSharePublic: "",
  nodeIds: { positive: "", negative: "", sampler: "", latent: "", image: "" },
};

const STYLE_ID = "sb-panel-style";
const CSS = `
.sb-root{
  --sb-accent:#3b82f6;
  --sb-fg:var(--input-text, var(--p-text-color, #e6e6e6));
  --sb-muted:var(--descrip-text, var(--p-text-muted-color, #9aa0a6));
  --sb-bg:var(--comfy-menu-bg, var(--p-content-background, #202020));
  --sb-card:var(--comfy-input-bg, rgba(127,127,127,.10));
  --sb-line:var(--border-color, var(--p-content-border-color, rgba(127,127,127,.28)));
  position:relative;display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;
  background:var(--sb-bg);color:var(--sb-fg);font-size:12px;line-height:1.45;
}
.sb-root *{box-sizing:border-box;}
.sb-root [hidden]{display:none !important;}
.sb-top{display:flex;align-items:flex-start;gap:8px;padding:10px 10px 8px;}
.sb-brand{flex:1;min-width:0;}
.sb-brand-title{font-size:13px;font-weight:600;letter-spacing:.3px;}
.sb-ver{
  font-size:9px;padding:1px 4px;border-radius:3px;background:rgba(127,127,127,.22);
  color:var(--sb-muted);font-weight:400;margin-left:4px;vertical-align:middle;letter-spacing:0;
}
.sb-brand-sub{color:var(--sb-muted);font-size:11px;margin-top:2px;}
.sb-top-actions{display:flex;gap:6px;flex-shrink:0;}
.sb-btn{
  border:1px solid var(--sb-line);background:var(--sb-card);color:var(--sb-fg);
  border-radius:6px;padding:4px 9px;font-size:11px;cursor:pointer;white-space:nowrap;
  transition:background .12s,border-color .12s;
}
.sb-btn:hover{border-color:var(--sb-accent);}
.sb-btn.primary{background:var(--sb-accent);border-color:var(--sb-accent);color:#fff;}
.sb-btn.primary:hover{filter:brightness(1.08);}
.sb-btn.dim{color:var(--sb-muted);}
.sb-btn.ok{border-color:#3fb950;color:#3fb950;}
.sb-btn.bad{border-color:#f85149;color:#f85149;}
/* 分镜验收：合格浅绿底、不合格浅红底，待检保持原色 */
.sb-card.is-pass{background:rgba(63,185,80,.10);border-color:rgba(63,185,80,.45);}
.sb-card.is-fail{background:rgba(248,81,73,.10);border-color:rgba(248,81,73,.5);}
.sb-verdict{
  font-size:9.5px;padding:1px 6px;border-radius:9px;white-space:nowrap;cursor:pointer;
  border:1px solid var(--sb-line);color:var(--sb-muted);background:transparent;user-select:none;
}
.sb-verdict.pass{border-color:#3fb950;color:#3fb950;font-weight:600;}
.sb-verdict.fail{border-color:#f85149;color:#f85149;font-weight:600;}
.sb-video{display:flex;align-items:center;gap:6px;font-size:10.5px;color:var(--sb-muted);word-break:break-all;}
.sb-video b{color:var(--sb-fg);font-weight:500;}
.sb-player{display:flex;justify-content:center;background:#000;border-radius:6px;overflow:hidden;}
.sb-player video{display:block;max-width:100%;max-height:68vh;}
.sb-modal-foot .grow{flex:1 1 auto;min-width:0;}
.sb-paste{padding:0 10px 8px;display:flex;flex-direction:column;gap:6px;}
.sb-paste textarea{
  width:100%;height:120px;resize:vertical;border-radius:6px;border:1px solid var(--sb-line);
  background:var(--sb-card);color:var(--sb-fg);font-size:11px;line-height:1.5;padding:7px 8px;
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace;
}
.sb-paste textarea:focus{outline:none;border-color:var(--sb-accent);}
.sb-rule{display:flex;flex-direction:column;gap:5px;margin-top:6px;}
.sb-rule textarea{
  width:100%;height:132px;resize:vertical;border-radius:6px;border:1px solid var(--sb-line);
  background:var(--sb-card);color:var(--sb-fg);font-size:11px;line-height:1.5;padding:7px 8px;
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace;
}
.sb-rule textarea:focus{outline:none;border-color:var(--sb-accent);}
.sb-paste-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
.sb-hint{color:var(--sb-muted);font-size:10.5px;}
.sb-upload{margin:6px 0 2px;padding:7px 8px;border:1px solid var(--sb-line);border-radius:6px;background:var(--sb-card);}
.sb-upload-meta{display:flex;align-items:center;gap:8px;margin-bottom:5px;font-size:10.5px;flex-wrap:wrap;}
.sb-upload-meta [data-el="upload-text"]{color:var(--sb-fg);font-weight:500;}
.sb-upload-track{height:6px;border-radius:3px;background:rgba(127,127,127,.22);overflow:hidden;}
.sb-upload-fill{height:100%;width:0;border-radius:3px;background:var(--sb-accent);transition:width .18s ease;}
.sb-upload.done .sb-upload-fill{background:#22c55e;}
.sb-upload-spin{
  display:none;width:9px;height:9px;border:2px solid rgba(127,127,127,.35);
  border-top-color:var(--sb-accent);border-radius:50%;animation:sb-spin .8s linear infinite;
}
.sb-upload.running .sb-upload-spin{display:inline-block;}
@keyframes sb-spin{to{transform:rotate(360deg);}}
.sb-ready{
  display:flex;align-items:center;gap:6px;margin:0 10px 8px;padding:6px 8px;border-radius:7px;
  border:1px solid var(--sb-line);background:var(--sb-card);font-size:10.5px;color:var(--sb-muted);
}
.sb-ready .dot{width:7px;height:7px;border-radius:50%;background:#f0a020;flex:0 0 auto;}
.sb-ready.ok .dot{background:#3fb950;}
.sb-ready .txt{flex:1;min-width:0;line-height:1.4;}
.sb-ready .sb-btn{padding:2px 7px;font-size:10px;}
.sb-primary-row{display:flex;gap:6px;align-items:center;}
.sb-primary-row .sb-btn{flex:1;}
.sb-progress{display:flex;align-items:center;gap:6px;font-size:10.5px;color:var(--sb-muted);}
.sb-progress .track{flex:1;height:4px;border-radius:2px;background:rgba(127,127,127,.25);overflow:hidden;}
.sb-progress .bar{height:100%;width:0;background:#3fb950;transition:width .2s;}
.sb-frame{display:flex;align-items:center;gap:5px;font-size:10.5px;color:var(--sb-muted);}
.sb-frame .label{white-space:nowrap;}
.sb-frame select{
  flex:1;min-width:0;height:24px;border-radius:5px;border:1px solid var(--sb-line);
  background:var(--sb-card);color:var(--sb-fg);font-size:10.5px;padding:1px 4px;
}
.sb-frame select:focus{outline:none;border-color:var(--sb-accent);}
.sb-frame select[data-el="draft-select"]{flex:0 0 auto;width:64px;}
.sb-frame input.sb-num{flex:0 0 auto;width:56px;padding:2px 4px;font-size:11px;}
.sb-frame .sb-btn{padding:2px 7px;font-size:10px;}
.sb-ov{width:100%;border-collapse:collapse;font-size:10px;}
.sb-ov-bar{display:flex;align-items:center;gap:6px;margin-bottom:6px;}
.sb-ov th,.sb-ov td{border-bottom:1px solid var(--sb-line);padding:2px 3px;text-align:left;white-space:nowrap;}
.sb-ov th{color:var(--sb-muted);font-weight:500;}
.sb-ov td.done{color:#3fb950;}
.sb-ov tr.pass td{background:rgba(63,185,80,.10);}
.sb-ov tr.fail td{background:rgba(248,81,73,.10);}
.sb-ov td.verdict.pass{color:#3fb950;font-weight:600;}
.sb-ov td.verdict.fail{color:#f85149;font-weight:600;}
.sb-ov td.video{color:var(--sb-muted);max-width:220px;overflow:hidden;text-overflow:ellipsis;}
.sb-ov th.pick,.sb-ov td.pick{width:22px;text-align:center;padding-right:0;}
.sb-ov th.pick input,.sb-ov td.pick input{margin:0;cursor:pointer;}
.sb-ov .ov-btn{
  margin-left:3px;padding:0 3px;border:1px solid var(--sb-line);border-radius:3px;
  background:transparent;color:var(--sb-muted);font-size:10px;line-height:1.4;cursor:pointer;
}
.sb-ov .ov-btn.pass:hover{border-color:#3fb950;color:#3fb950;}
.sb-ov .ov-btn.fail:hover{border-color:#f85149;color:#f85149;}
.sb-ov .ov-link{
  padding:0;border:none;background:transparent;color:var(--sb-accent);font-size:10px;
  cursor:pointer;text-decoration:underline;text-underline-offset:2px;
}
.sb-todo{display:inline-flex;align-items:center;gap:4px;color:var(--sb-muted);font-size:10.5px;white-space:nowrap;cursor:pointer;}
.sb-guide ol{margin:0;padding-left:16px;display:flex;flex-direction:column;gap:3px;font-size:11px;line-height:1.55;}
.sb-guide li::marker{color:var(--sb-accent);font-weight:700;}
.sb-help{display:flex;flex-direction:column;gap:4px;font-size:10.5px;color:var(--sb-muted);line-height:1.45;}
.sb-help b{color:var(--sb-fg);font-weight:600;}
.sb-log{display:flex;flex-direction:column;gap:3px;font-size:10px;line-height:1.5;font-family:Consolas,monospace;}
.sb-log-row{display:flex;gap:6px;color:var(--sb-muted);white-space:pre-wrap;word-break:break-all;}
.sb-log-row span{color:#6b7280;flex-shrink:0;}
.sb-log-row.ok{color:#4ade80;}
.sb-log-row.err{color:#f87171;}
.sb-log-row.warn{color:#fbbf24;}
.sb-box{margin:0 10px 8px;border:1px solid var(--sb-line);border-radius:8px;overflow:hidden;flex-shrink:0;min-height:27px;}
.sb-box>summary{
  cursor:pointer;padding:6px 9px;font-size:11.5px;font-weight:600;color:var(--sb-fg);
  background:var(--sb-card);list-style:none;user-select:none;
}
.sb-box>summary::-webkit-details-marker{display:none;}
.sb-box>summary::before{content:"▸ ";color:var(--sb-muted);}
.sb-box[open]>summary::before{content:"▾ ";}
.sb-box-body{padding:8px 9px;display:flex;flex-direction:column;gap:7px;max-height:34vh;overflow:auto;}
.sb-field{display:flex;flex-direction:column;gap:3px;}
.sb-field>label{color:var(--sb-muted);font-size:10.5px;}
.sb-field input[type=text],.sb-field input[type=number],.sb-field select{
  width:100%;border:1px solid var(--sb-line);background:var(--sb-card);color:var(--sb-fg);
  border-radius:5px;padding:3px 6px;font-size:11px;height:24px;
}
.sb-field select{padding:2px 4px;}
.sb-field input:focus,.sb-field select:focus{outline:none;border-color:var(--sb-accent);}
.sb-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
.sb-row>*{flex:0 0 auto;}
.sb-row .grow{flex:1 1 auto;min-width:0;}
.sb-local-input{
  flex:1 1 150px;min-width:120px;height:24px;border:1px solid var(--sb-line);background:var(--sb-card);
  color:var(--sb-fg);border-radius:5px;padding:2px 6px;font-size:11px;
}
.sb-local-input:focus{outline:none;border-color:var(--sb-accent);}
.sb-chk{display:inline-flex;align-items:center;gap:4px;color:var(--sb-muted);font-size:10.5px;cursor:pointer;}
.sb-grid{display:grid;grid-template-columns:1fr;gap:7px;}
.sb-seed{display:flex;align-items:center;gap:6px;}
.sb-seed input{width:92px;}
.sb-tier-table{width:100%;border-collapse:collapse;font-size:10.5px;}
.sb-tier-table th,.sb-tier-table td{border-bottom:1px solid var(--sb-line);padding:3px 4px;text-align:left;vertical-align:top;}
.sb-tier-table th{color:var(--sb-muted);font-weight:500;white-space:nowrap;}
.sb-tier-table td{white-space:nowrap;}
.sb-toolbar{padding:0 10px 6px;display:flex;flex-direction:column;gap:6px;flex-shrink:0;}
.sb-chips{display:flex;gap:5px;flex-wrap:wrap;}
.sb-chip{
  border:1px solid var(--sb-line);background:transparent;color:var(--sb-muted);
  border-radius:999px;padding:2px 9px;font-size:10.5px;cursor:pointer;
}
.sb-chip.active{background:var(--sb-accent);border-color:var(--sb-accent);color:#fff;}
.sb-search{
  width:100%;height:26px;border-radius:6px;border:1px solid var(--sb-line);
  background:var(--sb-card);color:var(--sb-fg);font-size:11px;padding:3px 8px;
}
.sb-search:focus{outline:none;border-color:var(--sb-accent);}
.sb-list{flex:1;min-height:120px;overflow-y:auto;overflow-x:hidden;padding:0 10px 14px;display:flex;flex-direction:column;gap:7px;}
.sb-scene-head{
  display:flex;align-items:baseline;gap:6px;margin-top:6px;padding-bottom:3px;
  border-bottom:1px dashed var(--sb-line);font-weight:600;font-size:11.5px;
}
.sb-scene-head .sb-muted{font-weight:400;color:var(--sb-muted);font-size:10.5px;}
.sb-scene-note{color:var(--sb-muted);font-size:10.5px;line-height:1.4;margin:-2px 0 2px;}
.sb-card{
  border:1px solid var(--sb-line);border-left-width:3px;border-radius:8px;
  background:var(--sb-card);padding:7px 8px;display:flex;flex-direction:column;gap:5px;
}
.sb-tier-A{border-left-color:#5b8def;}
.sb-tier-B{border-left-color:#3fb950;}
.sb-tier-C{border-left-color:#d29922;}
.sb-card.is-applied{box-shadow:inset 0 0 0 1px rgba(63,185,80,.45);}
.sb-card-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
.sb-code{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;font-weight:600;}
.sb-tier{
  display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;
  border-radius:4px;padding:0 4px;font-size:10px;font-weight:700;color:#fff;background:#666;
}
.sb-tier.A{background:#5b8def;}
.sb-tier.B{background:#2f9e44;}
.sb-tier.C{background:#b8860b;}
.sb-card-meta{color:var(--sb-muted);font-size:10.5px;display:flex;gap:5px;flex-wrap:wrap;}
.sb-check{margin-left:auto;color:#3fb950;font-weight:700;font-size:11px;}
.sb-fight{
  font-size:9.5px;padding:1px 5px;border-radius:9px;white-space:nowrap;cursor:pointer;
  border:1px solid var(--sb-line);color:var(--sb-muted);background:transparent;user-select:none;
}
.sb-fight.on{border-color:#f97316;color:#fb923c;background:rgba(249,115,22,.14);font-weight:600;}
.sb-fight:hover{border-color:var(--sb-accent);}
.sb-joint{
  font-size:9.5px;padding:1px 5px;border-radius:9px;white-space:nowrap;cursor:default;
  border:1px solid var(--sb-line);color:var(--sb-muted);background:transparent;
}
.sb-joint.cont{border-color:#22c55e;color:#4ade80;}
.sb-joint.cut{border-color:#60a5fa;color:#93c5fd;}
.sb-joint.hard{border-color:#ef4444;color:#f87171;}
.sb-joint.unknown{border-color:#f59e0b;color:#fbbf24;}
.sb-zh{font-size:11.5px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
.sb-en{font-size:10.5px;line-height:1.45;color:var(--sb-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word;}
.sb-zh.open,.sb-en.open{display:block;-webkit-line-clamp:unset;}
.sb-line{font-size:10.5px;color:var(--sb-muted);line-height:1.45;word-break:break-word;}
.sb-line b{color:var(--sb-fg);font-weight:500;}
.sb-tags{display:flex;gap:4px;flex-wrap:wrap;}
.sb-tag{
  font-size:10px;padding:1px 5px;border-radius:4px;background:rgba(127,127,127,.18);
  color:var(--sb-fg);font-family:ui-monospace,Consolas,monospace;
}
.sb-params{
  font-size:10px;color:var(--sb-muted);line-height:1.5;border-top:1px dashed var(--sb-line);
  padding-top:4px;word-break:break-word;
}
.sb-actions{display:flex;gap:5px;flex-wrap:wrap;}
.sb-actions .sb-btn{padding:3px 7px;font-size:10.5px;}
.sb-msg{font-size:10.5px;color:var(--sb-muted);min-height:0;}
.sb-msg.ok{color:#3fb950;}
.sb-msg.err{color:#f85149;}
.sb-more{width:100%;padding:7px;margin-top:2px;}
.sb-empty{padding:18px 6px;color:var(--sb-muted);display:flex;flex-direction:column;gap:6px;font-size:11px;}
.sb-empty b{color:var(--sb-fg);font-weight:600;}
.sb-sample{
  margin:0;padding:7px 8px;border-radius:6px;border:1px solid var(--sb-line);background:var(--sb-card);
  color:var(--sb-fg);font-family:ui-monospace,Consolas,monospace;font-size:10px;line-height:1.5;
  white-space:pre-wrap;word-break:break-all;max-height:150px;overflow:auto;
}
.sb-drop{
  position:absolute;inset:0;display:none;align-items:center;justify-content:center;
  background:rgba(59,130,246,.18);border:2px dashed var(--sb-accent);border-radius:8px;
  color:#fff;font-size:13px;font-weight:600;z-index:20;pointer-events:none;
}
.sb-root.dragging .sb-drop{display:flex;}
.sb-toast{
  position:absolute;left:10px;right:10px;bottom:10px;padding:6px 9px;border-radius:6px;
  background:rgba(24,24,24,.96);color:#eee;font-size:11px;border:1px solid var(--sb-line);
  box-shadow:0 6px 18px rgba(0,0,0,.35);z-index:30;
}
.sb-toast.ok{border-color:#3fb950;}
.sb-toast.warn{border-color:#d29922;}
.sb-toast.err{border-color:#f85149;}
.sb-modal{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.62);}
.sb-modal-box{width:min(880px,96vw);max-height:92vh;display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:8px;border:1px solid var(--sb-line);background:var(--sb-bg);color:var(--sb-fg);box-shadow:0 18px 48px rgba(0,0,0,.5);}
.sb-modal-head{display:flex;align-items:baseline;gap:8px;}
.sb-modal-head .sb-btn{margin-left:auto;}
.sb-modal-canvas{display:flex;justify-content:center;background:#000;border-radius:6px;overflow:hidden;}
.sb-modal-canvas canvas{display:block;max-width:100%;cursor:crosshair;touch-action:none;}
.sb-modal-foot{display:flex;align-items:center;gap:6px;}
.sb-cut{display:flex;align-items:center;gap:8px;margin-top:6px;font-size:11px;color:var(--sb-muted);}
.sb-cut label{display:flex;align-items:center;gap:4px;cursor:pointer;}
.sb-cut select{
  background:var(--sb-card);color:var(--sb-fg);border:1px solid var(--sb-line);
  border-radius:4px;padding:1px 4px;font-size:11px;
}
.sb-ov input[type=text]{
  width:86px;background:var(--sb-card);color:var(--sb-fg);border:1px solid var(--sb-line);
  border-radius:4px;padding:1px 4px;font-size:10px;
}
`;

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function injectStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}

// 武打镜头判定：命中 1 个打斗动作词，或 3 种「抓按推撞」类肢体接触词
const FIGHT_VIOLENT_RE =
  /拳|踢|踹|搏斗|格斗|打斗|扭打|厮打|扑倒|扑上来|扑住|按倒|被打|打倒|推倒|摔倒|压倒|掐|拖拽|抢夺|抢过|抢走|抢袋|夺下|耳光|殴打|击打|揍|锁喉|杖击|棍击/g;
const FIGHT_CONTACT_RE = /抓|按|推|撞|挥|拉|扯/g;
// 英文打斗动作词：只收明确的肢体冲突；strike / slam / attack / fist 在灯光、雨声、
// 摔门、握拳里也会出现，不能单独作为开武打 LoRA 的依据
const FIGHT_EN_RE =
  /\b(punch(?:es|ed|ing)?|kick(?:s|ed|ing)?|grapple[ds]?|wrestl(?:e|es|ed|ing)|tackl(?:e|es|ed|ing)|combat|melee|brawl(?:s|ing)?|scuffle[ds]?|fight(?:s|ing)?|slap(?:s|ped|ping)?|shove[ds]?|shoving|choke[ds]?|choking|strangl(?:e|es|ed|ing)|uppercut(?:s|ed|ing)?|headbutt(?:s|ed|ing)?|fistfight(?:s|ing)?|pistol[- ]whip(?:s|ped|ping)?)\b/gi;
// 「抱拳」「拳头大的石头」「抢话」「不抢到他前面」不是打斗
const FIGHT_NOISE_RE = /抱拳|拳头大|抢话|抢到|抢先|抢救|抢修/g;
// 只看 主体/画面/动作 三段：运镜「推」、光「打在」会污染判断
const FIGHT_SECTION_RES = [
  /主体[：:]([\s\S]*?)(?=画面[：:]|光[：:]|镜头[：:]|构图[：:]|运镜[：:]|动作[：:]|时间[：:]|$)/,
  /画面[：:]([\s\S]*?)(?=光[：:]|镜头[：:]|构图[：:]|运镜[：:]|动作[：:]|时间[：:]|$)/,
  /动作[：:]([\s\S]*?)(?=时间[：:]|$)/,
];

function unitFightText(unit) {
  const zh = String(unit.promptZh || "");
  const parts = FIGHT_SECTION_RES.map((re) => (zh.match(re) || [])[1] || "");
  const body = parts.join(" ").trim() || zh;
  return `${body} ${unit.promptEn || ""} ${unit.continuity || ""} ${unit.retention || ""}`.replace(
    FIGHT_NOISE_RE,
    " "
  );
}

/** 从分镜文字判断这一镜是不是打斗，命中就自动开武打 LoRA */
function looksLikeFight(unit) {
  const text = unitFightText(unit);
  const violent = (text.match(FIGHT_VIOLENT_RE) || []).length + (text.match(FIGHT_EN_RE) || []).length;
  const contact = new Set(text.match(FIGHT_CONTACT_RE) || []).size;
  return violent >= 1 || contact >= 3;
}

/** 武打速度滑块（-10 ~ +10）：按档位的动作幅度映射（未写入参数时回落到档位默认值） */
function fightSpeedFor(unit) {
  const params = unit.params || cloneTierDefaults()[unit.tier] || cloneTierDefaults().B;
  const motion = String((params && params.motion) || "");
  if (motion.includes("高")) return 6;
  if (motion.includes("低")) return 1;
  return 3;
}

/** 从 /history 的结果里收集输出视频（VHS_VideoCombine 把 mp4 放在 gifs 里） */
function collectOutputVideos(entry) {
  const found = [];
  const outputs = (entry && entry.outputs) || {};
  for (const nodeId of Object.keys(outputs)) {
    const bucket = outputs[nodeId] || {};
    for (const key of ["gifs", "videos", "video", "images"]) {
      const list = bucket[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || !item.filename) continue;
        if (!/\.(mp4|webm|mov|mkv)$/i.test(String(item.filename))) continue;
        const subfolder = item.subfolder || "";
        if (found.some((it) => it.filename === item.filename && it.subfolder === subfolder)) continue;
        found.push({ filename: item.filename, subfolder, type: item.type || "output" });
      }
    }
  }
  return found;
}

function loadState() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {};
  } catch (error) {
    saved = {};
  }
  const settings = saved.settings || {};
  const settingsRev = Number(saved.settingsRev) || 0;
  return {
    raw: typeof saved.raw === "string" ? saved.raw : "",
    applied: saved.applied && typeof saved.applied === "object" ? saved.applied : {},
    // 上游改动导致作废、需要重跑的段（卡片上显示 ⟳）
    stale: saved.stale && typeof saved.stale === "object" ? saved.stale : {},
    // 上次应用时的参数指纹：内容没变时重复应用不作废下游
    fingerprint: saved.fingerprint && typeof saved.fingerprint === "object" ? saved.fingerprint : {},
    images: saved.images && typeof saved.images === "object" ? saved.images : {},
    tags: saved.tags && typeof saved.tags === "object" ? saved.tags : {},
    // 每镜生成出来的视频（自动模式记录），供下一镜当参考视频/抽末帧用
    shots: saved.shots && typeof saved.shots === "object" ? saved.shots : {},
    // 每镜最近一次成片：只给列表显示视频名/回看用，不参与接续
    videos: saved.videos && typeof saved.videos === "object" ? saved.videos : {},
    // 本镜手动从上一镜末帧取的图（key 是单元编号）
    continuity: saved.continuity && typeof saved.continuity === "object" ? saved.continuity : {},
    // 自动模式最后一条状态（停在哪、为什么停）
    autoNote: typeof saved.autoNote === "string" ? saved.autoNote : "",
    // 每镜的武打开关（用户手动覆盖自动判断，true/false）
    fight: saved.fight && typeof saved.fight === "object" ? saved.fight : {},
    // 每镜验收结论："pass" 合格 / "fail" 不合格（没有 = 待检）
    verdict: saved.verdict && typeof saved.verdict === "object" ? saved.verdict : {},
    // 面板日志：做过什么、哪里报错（刷新页面后还留着）
    log: Array.isArray(saved.log) ? saved.log.slice(-200) : [],
    // 从 09 分镜表按镜号补出来的素材编号（刷新后 raw 重新解析会丢，这里补回去）
    assetExtra: saved.assetExtra && typeof saved.assetExtra === "object" ? saved.assetExtra : {},
    // 03 / 09 读进来的「编号 → 名称」（不在 raw 里）：新版 12 只有素材名字，刷新后靠它补编号
    assetNames: saved.assetNames && typeof saved.assetNames === "object" ? saved.assetNames : {},
    // 13 段清单判定的「尾帧续接」段（正文只有 17 / 25 写了 continue，20 / 30 靠清单），刷新后叠回
    continuitySegments:
      saved.continuitySegments && typeof saved.continuitySegments === "object" ? saved.continuitySegments : {},
    // 14-挂图清单.json（出包端算好的「段 / 镜 → 图位 → 素材文件」），刷新后照旧挂图
    attach: saved.attach && typeof saved.attach === "object" ? saved.attach : null,
    // 13b 与 14 的对照结论（段数 / 镜头区间 / 图位顺序）；非空 = 混包或错位，禁止按清单挂图
    attachIssues: Array.isArray(saved.attachIssues) ? saved.attachIssues : [],
    // 缺 14 时按素材编号挂过图的单元：卡片标红「未校验」
    unverified: saved.unverified && typeof saved.unverified === "object" ? saved.unverified : {},
    draftBase:
      saved.draftBase &&
      typeof saved.draftBase === "object" &&
      (saved.draftBase.native === true || (saved.draftBase.width && saved.draftBase.height))
        ? saved.draftBase
        : null,
    // 画质档：默认草稿；只有明确选过成片才记住成片
    quality: saved.quality === "final" ? "final" : "draft",
    // 总清单里的勾选：键为镜号，值为 false 表示不跑这一镜（没有记录 = 勾选）
    selected: saved.selected && typeof saved.selected === "object" ? saved.selected : {},
    settings: {
      ...DEFAULT_SETTINGS,
      ...settings,
      // v2 起参考素材默认按原图上传（白底交给提示词规则处理），旧设置里的抠图开关一并关掉
      cutout: settingsRev >= 2 ? settings.cutout === true : false,
      // v3 起武打 LoRA 默认不自动开：导演口径本工作流不用动作 LoRA，需要时手动勾
      fightAuto: settingsRev >= 3 ? settings.fightAuto === true : false,
      nodeIds: { ...DEFAULT_SETTINGS.nodeIds, ...(settings.nodeIds || {}) },
    },
    doc: null,
    filterScene: "all",
    search: "",
    expanded: {},
    hideDone: false,
    renderLimit: 80,
    imageFiles: [],
    planIndex: null,
  };
}

function seedLabel(settings) {
  return settings.randomSeed ? "随机" : String(settings.seed);
}

function renderTierTable(params) {
  const rows = [
    ["分辨率", (p) => `${p.width}×${p.height}`],
    ["帧数／帧率", (p) => `${p.frames} ／ ${p.fps}`],
    ["步数", (p) => p.steps],
    ["CFG", (p) => p.cfg],
    ["采样器／调度器", (p) => `${p.sampler} ／ ${p.scheduler}`],
    ["shift", (p) => p.shift],
    ["降噪", (p) => p.denoise],
    ["动作幅度", (p) => p.motion || "-"],
    ["候选条数", (p) => p.candidates],
  ];
  const tiers = ["A", "B", "C"];
  const head = `<tr><th>参数</th>${tiers.map((t) => `<th>${escapeHtml(params[t].name)}</th>`).join("")}</tr>`;
  const body = rows
    .map(
      ([label, getter]) =>
        `<tr><th>${escapeHtml(label)}</th>${tiers
          .map((t) => `<td>${escapeHtml(getter(params[t]))}</td>`)
          .join("")}</tr>`
    )
    .join("");
  return `<table class="sb-tier-table">${head}${body}</table>`;
}

const LIBRARY_KEY = "comfy.storyboard.library.v1";
const LOCAL_SHARE_APP = "sb-local-share";
const DEFAULT_LOCAL_SHARE_URL = "http://127.0.0.1:53318";
const localShareCache = { base: "", at: 0, info: null };
let localShareHintShown = false;

// 手动执行完成后的成片记录：模块级只注册一次监听，交给当前面板实例处理；
// 避免切侧栏页 / 重建面板后旧实例重复监听，把新成片写到旧 state 里
let activeShotHooks = { start: () => {}, success: () => {} };
// 自动模式是否在跑（跨面板实例共享）：旧实例还在跑自动时，新实例的监听不能插手记录/作废下游
let activeAutoRun = false;
// 服务端是否在执行任务（H3 链式工作流跑一段落盘一段，面板要在执行中轮询 segments 回填进度）
let serverExecuting = false;
let activeOutputPoll = null;
let pollTicks = 0;
let backendChainWarned = false;

/** 问一下服务端队列里有没有正在跑的任务：事件漏了（刷新页面 / 前端事件格式不同）时兜底 */
async function probeServerBusy() {
  try {
    const response = await api.fetchApi("/queue", { cache: "no-store" });
    if (!response || !response.ok) return false;
    const data = await response.json();
    const running = data && Array.isArray(data.queue_running) ? data.queue_running : [];
    return running.length > 0;
  } catch (error) {
    return false;
  }
}

if (typeof api.addEventListener === "function") {
  api.addEventListener("execution_start", (event) => {
    serverExecuting = true;
    const promptId = event && event.detail && event.detail.prompt_id;
    if (promptId) activeShotHooks.start(promptId);
  });
  api.addEventListener("executing", (event) => {
    const detail = event && event.detail;
    // 新版前端 detail 是 {node, display_node, prompt_id}，旧版是节点 id 字符串。
    // 只在这里标「在跑」，不在这里判结束（结束统一由下面三个终止事件收尾）
    if (detail == null) return;
    if (typeof detail === "object" && detail.node == null) return;
    serverExecuting = true;
  });
  api.addEventListener("progress", () => {
    serverExecuting = true;
  });
  api.addEventListener("execution_success", (event) => {
    serverExecuting = false;
    const promptId = event && event.detail && event.detail.prompt_id;
    if (promptId) activeShotHooks.success(promptId);
  });
  api.addEventListener("execution_error", () => {
    serverExecuting = false;
  });
  api.addEventListener("execution_interrupted", () => {
    serverExecuting = false;
  });
}
if (typeof setInterval === "function") {
  setInterval(() => {
    if (typeof activeOutputPoll !== "function") return;
    pollTicks += 1;
    if (serverExecuting) {
      // 链式工作流一段一段落盘：执行中每 5 秒扫一次输出目录，每完成一段状态就刷新
      activeOutputPoll();
      // 偶尔核对队列，防止没收到终止事件导致一直空轮询
      if (pollTicks % 12 === 0) {
        probeServerBusy().then((busy) => {
          if (!busy) serverExecuting = false;
        });
      }
      return;
    }
    // 没在执行：每 15 秒探一次队列，面板打开时任务已在跑也能恢复轮询
    if (pollTicks % 3 !== 0) return;
    probeServerBusy().then((busy) => {
      if (!busy || typeof activeOutputPoll !== "function") return;
      serverExecuting = true;
      activeOutputPoll();
    });
  }, 5000);
}

/** 输出文件名 / 保存前缀 → 单元编号：面板把保存节点前缀写成 `<单元编号>_` */
function unitIdFromOutputName(value, units) {
  const name = String(value || "");
  if (!name) return "";
  let best = "";
  for (const unit of units || []) {
    const id = String((unit && unit.id) || "");
    if (!id) continue;
    if (name === id || name.startsWith(`${id}_`) || name.startsWith(`${id}-`) || name.startsWith(`${id}.`)) {
      if (id.length > best.length) best = id;
    }
  }
  return best;
}

/** 一条输出记录属于哪一镜：H3 链式分段带 shotId（缺了按 chainIndex 查 Plan / 单元顺序），普通输出按文件名前缀 */
function unitIdFromOutputItem(item, units, planShotIds) {
  if (!item) return "";
  const list = units || [];
  const matchId = (value) => {
    const hint = String(value || "").trim();
    if (!hint) return "";
    const exact = list.find((unit) => unit && String(unit.id) === hint);
    if (exact) return exact.id;
    return unitIdFromOutputName(hint, list);
  };
  let hit = matchId(item.shotId);
  if (hit) return hit;
  hit = unitIdFromOutputName(item.filename, list);
  if (hit) return hit;
  if (item.chain) {
    const index = Number(item.chainIndex) || 0;
    if (index >= 1) {
      // 旧版插件不写 plan.json 时，用工作流 Plan 节点的镜序补分镜 id
      if (Array.isArray(planShotIds) && planShotIds.length) {
        hit = matchId(planShotIds[index - 1]);
        if (hit) return hit;
      }
      // 最后兜底：Plan 的镜序与分镜单元顺序一致（面板「写入全部」就是按这个顺序写的）
      if (index <= list.length) {
        const unit = list[index - 1];
        if (unit && unit.id) return unit.id;
      }
    }
  }
  return "";
}

/** 一次 /history 记录属于哪一镜：先看输出文件名前缀，再看提交工作流里的 filename_prefix */
function unitIdFromHistoryEntry(entry, units) {
  for (const video of collectOutputVideos(entry)) {
    const id = unitIdFromOutputName(video.filename, units);
    if (id) return id;
  }
  const prompt = entry && Array.isArray(entry.prompt) ? entry.prompt : null;
  const graph = prompt && prompt[2] && typeof prompt[2] === "object" ? prompt[2] : null;
  if (graph) {
    for (const node of Object.values(graph)) {
      const inputs = node && node.inputs;
      if (!inputs) continue;
      const prefix = inputs.filename_prefix;
      if (typeof prefix !== "string" || !prefix) continue;
      const id = unitIdFromOutputName(prefix, units);
      if (id) return id;
    }
  }
  return "";
}

/**
 * 素材库放在模块作用域：切换侧栏页签会重建面板实例，
 * 文件句柄、上传进度都必须活过重建，否则上传承接会被打断、素材库变空。
 */
const libraryStore = loadLibraryStore();
const fileHandles = new Map();
/** 本次会话已经确认过「在 ComfyUI input 里」的文件名，避免每次应用都发 HEAD */
const verifiedInput = new Set();
/** 服务器 input 文件的 SHA-1 缓存：14 清单给了 sha1 时用来核对是不是同一张图 */
const sha1Cache = new Map();
let librarySync = null; // { total, done, uploaded, failed, running }
let libraryListener = () => {};

function loadLibraryStore() {
  try {
    const saved = JSON.parse(localStorage.getItem(LIBRARY_KEY) || "{}") || {};
    const files = Array.isArray(saved.files) ? saved.files.filter((entry) => entry && entry.name) : [];
    return { files, importedAt: Number(saved.importedAt) || 0 };
  } catch (error) {
    return { files: [], importedAt: 0 };
  }
}

function saveLibraryStore() {
  try {
    localStorage.setItem(
      LIBRARY_KEY,
      JSON.stringify({ files: libraryStore.files, importedAt: libraryStore.importedAt })
    );
  } catch (error) {
    /* 本地存储写满时只保留内存里的素材库 */
  }
}

/** input 里的相对文件名拆成 subfolder + filename（关键帧自动抽帧存在 input/keyframes/ 下） */
function splitInputName(name) {
  const normalized = String(name || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  const at = normalized.lastIndexOf("/");
  if (at < 0) return { subfolder: "", filename: normalized };
  return { subfolder: normalized.slice(0, at), filename: normalized.slice(at + 1) };
}

export function createStoryboardPanel(root, app) {
  injectStyle();

  const state = loadState();
  if (state.raw) {
    // raw 可能是 JSON / CSV / txt / 六段式，统一走内容识别；刷新后素材补丁再叠回去
    state.doc = parseAnyStoryboard(state.raw);
    // 03 / 09 的「编号 → 名称」不在 raw 里，先叠回来；新版 12 只有素材名字，靠它补编号
    state.doc.assetNames = { ...(state.assetNames || {}), ...(state.doc.assetNames || {}) };
    resolveBindingAssets(state.doc.units, state.doc.assetNames);
    resolveAudioRefs(state.doc.units, state.doc.assetNames);
    // 分段投喂：刷新后正文只认得出 17 / 25，20 / 30 的「尾帧续接」从本地存回来
    state.doc.units.forEach((unit) => {
      if (state.continuitySegments[unit.id]) unit.continuityFromPrev = true;
    });
    applyStoredUnitAssets();
    // 旧版面板存下来的挂图清单没有 broken / segmentShots：对照不了，直接作废
    if (state.attach && (!state.attach.segmentShots || !state.attach.broken)) {
      state.attach = null;
      state.attachIssues = [];
      state.log.push({
        at: Date.now(),
        kind: "warn",
        text: "旧版面板存的 14 挂图清单缺少段镜头对照字段，已作废：请把 13 + 14 重新多选导入一次",
      });
      if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
    }
    // 清单和文本的对照结论按当前文本重算（文本可能换过，但清单不变）
    if (state.attach) {
      state.attachIssues = checkAttachAgainstDoc(state.doc, state.attach).issues;
    }
    // 载入诊断：整份分镜一个素材编号都没有时，把原因写进日志，免得只看到「本批素材 0 行」
    const units = state.doc.units || [];
    if (units.length && units.every((unit) => !(unit.assets || []).length)) {
      state.log.push({
        at: Date.now(),
        kind: "warn",
        text: "这份分镜没有解析出任何素材编号：单元里的「素材绑定」是空的。请连 09-分镜表.json 一起导入（面板会按镜号补编号），素材库的图才能和镜头对上",
      });
      if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
    }
  }

  /** 把持久化的「按镜号补出来的素材编号」叠回单元 */
  function applyStoredUnitAssets() {
    if (!state.doc || !state.assetExtra) return;
    state.doc.units.forEach((unit) => {
      const extra = state.assetExtra[unit.id];
      if (!Array.isArray(extra) || !extra.length) return;
      const have = new Set(unit.assets || []);
      extra.forEach((code) => {
        if (!code || have.has(code)) return;
        have.add(code);
        (unit.assets || (unit.assets = [])).push(code);
      });
    });
  }

  let searchTimer = null;
  let toastTimer = null;
  let applying = false;
  // 全自动：应用一镜 → 排队 → 等生成完成 → 下一镜
  let autoRunning = false;
  let autoStopRequested = false;
  // 记录上一镜写进加载图像节点的首帧，下一镜没有素材时要把它清掉
  let lastAppliedImage = null;
  // 本镜实际接上的上一镜参考视频（提示词里要写 <Video 1>）
  let lastVideoBound = null;
  // 最近一次应用并排队的镜，手动点「运行」后把输出视频记到它名下
  let appliedUnitId = null;

  root.classList.add("sb-root");
  root.innerHTML = `
    <div class="sb-top">
      <div class="sb-brand">
        <div class="sb-brand-title">分镜提示词面板 <span class="sb-ver" data-el="version">${PANEL_VERSION}</span></div>
        <div class="sb-brand-sub" data-el="summary">尚未导入文档</div>
      </div>
      <div class="sb-top-actions">
        <button class="sb-btn" data-el="pick">导入分镜</button>
        <button class="sb-btn" data-el="pick-folder" title="选整个提示词包文件夹（含子目录）">文件夹</button>
        <button class="sb-btn" data-el="pick-assets">素材库</button>
        <button class="sb-btn" data-el="paste-toggle">粘贴</button>
        <button class="sb-btn" data-el="update" title="检查并更新插件（git pull，更新后刷新页面）">⟳</button>
      </div>
      <input type="file" data-el="file" accept=".md,.markdown,.txt,.json,.csv,.zip,text/markdown,application/json,text/csv,application/zip" multiple hidden>
      <input type="file" data-el="pack-folder" webkitdirectory directory multiple hidden>
      <input type="file" data-el="folder" webkitdirectory directory multiple hidden>
    </div>

    <div class="sb-ready" data-el="ready">
      <span class="dot"></span>
      <span class="txt" data-el="ready-text">正在检查工作流…</span>
      <button class="sb-btn" data-el="diagnose" title="检查识别到了哪些节点">诊断</button>
      <button class="sb-btn" data-el="redetect">重新识别</button>
    </div>

    <details class="sb-box sb-guide" data-el="guide">
      <summary>怎么用（三步）</summary>
      <div class="sb-box-body">
        <ol>
          <li><b>导入分镜</b>：点右上角「导入分镜」选 .md / .zip / 多个文件，或点「文件夹」选整个提示词包目录，也可以把文件 / 文件夹直接拖进来；豆包提示词包优先选 <b>09-分镜表.json</b>，也可以一次多选 09 / 07 / 05（连同 03 素材表、04 声音与对白表），镜数不一致时以 09 为准。新版包请把 <b>14-挂图清单.json</b> 一起选上：面板按清单的数组顺序逐位挂图，缺一张会直接报「第 N 张缺图」并禁止排队。</li>
          <li><b>导入素材库</b>：点「素材库」选母库文件夹；文件名里带 S-01 / R-01 / S02-U01 的会自动对上。新版交付包直接选 <b>.zip</b> 整包导入即可：包里的 <b>素材图/</b> 和 <b>素材音频/</b> 会自动进素材库（预演、坐标卡不会收）。若服务器上传慢，可在素材库点「下载本地服务」启动本机下载服务，点「上传素材」时由服务器直接从本机拉取。</li>
          <li><b>打开工作流</b>：在 ComfyUI 里打开你要用的图生视频工作流（面板顶部变绿就说明认到了）。</li>
          <li><b>按顺序做</b>：点下面的「应用下一镜」，素材会自动上传并填好，再回 ComfyUI 点「运行」；出完 4 条再回来点下一镜。</li>
        </ol>
        <div class="sb-hint">看不懂参数没关系，全部已经按手册的 A／B／C 档算好，按钮会自动填进工作流。</div>
        <div class="sb-hint">注意：合成好的首帧图，文件名带上镜号（如 S02-U01.png）会被优先当作这一镜的首帧。</div>
        <div class="sb-hint">格式很宽松：标题 # 可省略、竖线 ｜ 或 / 都行、S02U01 也认；只要出现镜号就能拆出镜头。</div>
        <div class="sb-hint">提示词包：09 JSON 字段最全；07 CSV 按表头对列；05 TXT 只带时长/机位与英文提示词；12 结构化成片提示词是六段式单元稿；04 声音与对白表会按镜号并进台词。视频提示词末尾的 Negative 段会自动拆出来单独显示。</div>
      </div>
    </details>

    <div class="sb-paste" data-el="paste" hidden>
      <textarea data-el="text" spellcheck="false" placeholder="粘贴分镜执行卡（Markdown），或提示词包 JSON / CSV / 05-视频提示词.txt"></textarea>
      <div class="sb-paste-actions">
        <button class="sb-btn primary" data-el="parse">解析</button>
        <button class="sb-btn" data-el="clear">清空</button>
        <span class="sb-hint">也可以把 .md / .json 文件拖进面板</span>
      </div>
    </div>

    <details class="sb-box" data-el="settings-box">
      <summary>高级设置（不懂可以不管）</summary>
      <div class="sb-box-body">
        <div class="sb-field">
          <label>提示词拼接方式</label>
          <select data-el="mode">
            <option value="zh+en+quality">中文 + 英文 + 质感串</option>
            <option value="en+quality">英文 + 质感串</option>
            <option value="zh+quality">仅中文 + 质感串</option>
            <option value="zh+en">中文 + 英文</option>
            <option value="en">仅英文</option>
            <option value="zh">仅中文</option>
          </select>
        </div>
        <div class="sb-field">
          <label>质感串（英文，可留空）</label>
          <input type="text" data-el="quality" placeholder="从母库末尾复制英文质感串">
        </div>
        <div class="sb-field">
          <label>负面提示词</label>
          <input type="text" data-el="negative" placeholder="blurry, extra fingers, deformed face">
        </div>
        <label class="sb-chk"><input type="checkbox" data-el="syncneg"> 应用提示词时同时写入负面节点</label>
        <div class="sb-field">
          <label>随机种子</label>
          <div class="sb-seed">
            <input type="number" data-el="seed" min="0" step="1">
            <button class="sb-btn" data-el="dice" title="换一个固定种子">🎲</button>
            <label class="sb-chk"><input type="checkbox" data-el="random">每次应用随机</label>
          </div>
        </div>
        <div class="sb-grid">
          <div class="sb-field">
            <label>正向提示词节点</label>
            <select data-el="node-positive"></select>
          </div>
          <div class="sb-field">
            <label>负面提示词节点</label>
            <select data-el="node-negative"></select>
          </div>
          <div class="sb-field">
            <label>采样器节点</label>
            <select data-el="node-sampler"></select>
          </div>
          <div class="sb-field">
            <label>画幅／视频节点</label>
            <select data-el="node-latent"></select>
          </div>
          <div class="sb-field">
            <label>首帧图节点（加载图像）</label>
            <select data-el="node-image"></select>
          </div>
        </div>
        <div class="sb-row">
          <button class="sb-btn" data-el="detect">自动识别节点</button>
          <button class="sb-btn" data-el="refresh-nodes">刷新节点列表</button>
        </div>
      </div>
    </details>

    <details class="sb-box">
      <summary>参数三档（解析结果）</summary>
      <div class="sb-box-body" data-el="tiers"></div>
    </details>

    <details class="sb-box" data-el="overview-box">
      <summary>分镜总清单（每镜参数一览）</summary>
      <div class="sb-box-body" data-el="overview"></div>
    </details>

    <details class="sb-box">
      <summary>本批素材（编号 / 名称 / 用到的镜头）</summary>
      <div class="sb-box-body" data-el="assets"></div>
    </details>

    <details class="sb-box">
      <summary>这些参数是什么意思</summary>
      <div class="sb-box-body sb-help">
        <div><b>A 档 · 静</b>：空教室、道具、静物这类没有人大幅动的镜头。</div>
        <div><b>B 档 · 人像（默认）</b>：单人或两人说话、近景中景，手册里的默认档。</div>
        <div><b>C 档 · 动</b>：多人、翻倒、挣扎、跑动，动作多、步数多一点。</div>
        <div><b>步数</b>：8 是画质和速度的平衡点；24 给动作多的镜头。</div>
        <div><b>CFG</b>：4.5 表示“听话程度”，一般不用动。</div>
        <div><b>shift</b>：画面硬不硬，静 5、人像 6、动作 7。</div>
        <div><b>降噪</b>：图生视频必须 1.0，低了等于没动。</div>
        <div><b>种子</b>：同一个种子出图更接近；想换一条就点 🎲 或选“每次随机”。</div>
        <div><b>81 帧 / 16fps</b>：约 5 秒，手册里一条卡的实际生成长度。</div>
      </div>
    </details>

    <details class="sb-box">
      <summary>面板日志（操作 / 报错）<span class="sb-hint" data-el="log-count"></span></summary>
      <div class="sb-box-body">
        <div class="sb-log" data-el="log"></div>
        <div class="sb-row">
          <button class="sb-btn" data-el="log-copy">复制日志</button>
          <button class="sb-btn" data-el="log-clear">清空日志</button>
        </div>
      </div>
    </details>

    <div class="sb-toolbar">
      <div class="sb-primary-row">
        <button class="sb-btn primary" data-el="next">▶ 应用下一镜</button>
        <label class="sb-todo"><input type="checkbox" data-el="hide-done"> 隐藏已做</label>
      </div>
      <div class="sb-frame" data-el="draft-row" hidden>
        <span class="label">画质</span>
        <select data-el="draft-select" title="草稿：低分辨率 + 少步数快速试跑；成片：按分镜分辨率生成">
          <option value="final">成片</option>
          <option value="draft">草稿</option>
        </select>
        <span class="label">步数</span>
        <input class="sb-num" type="number" min="1" max="60" step="1" data-el="quality-steps" title="当前档位的采样步数；改完按这个值生成">
        <span class="label">像素</span>
        <input class="sb-num" type="number" min="0.1" max="4" step="0.05" data-el="quality-mp" title="当前档位的像素档；改完按这个值生成">
        <span class="sb-hint" data-el="draft-text"></span>
      </div>
      <div class="sb-frame">
        <label class="sb-chk"><input type="checkbox" data-el="auto"> 全自动</label>
        <span class="sb-hint grow" data-el="auto-text">开启后自动：应用 → 排队 → 等生成完成 → 下一镜</span>
      </div>
      <div class="sb-frame">
        <label class="sb-chk"><input type="checkbox" data-el="contvideo" title="把上一镜生成的视频接到「参考视频1」，保持人物、服装、环境连续"> 接上一镜视频</label>
        <span class="sb-hint grow">跨镜接续用；如果某镜因此生成失败，可以先关掉再跑</span>
      </div>
      <div class="sb-frame">
        <label class="sb-chk"><input type="checkbox" data-el="fightauto" title="按分镜文字判断本镜是否武打，自动开关武打 LoRA 与速度滑块"> 武打自动</label>
        <span class="sb-hint grow">默认关；勾上后武打镜开 LoRA，卡片上的「武打」徽标可手动改</span>
      </div>
      <div class="sb-progress">
        <div class="track"><div class="bar" data-el="progress-bar"></div></div>
        <span data-el="progress-text">0 / 0</span>
      </div>
      <div class="sb-frame" data-el="frame-row">
        <span class="label" data-el="frame-label">首帧图</span>
        <select data-el="first-image"></select>
        <button class="sb-btn" data-el="refresh-images" title="刷新工作流 input 目录里的图片">↻</button>
      </div>
      <div class="sb-frame" data-el="plan-row" hidden>
        <span class="label" data-el="plan-label">H3 计划</span>
        <select data-el="plan-shot"></select>
        <button class="sb-btn" data-el="plan-sync" title="把整份分镜写入 H3 计划">⇩ 写入全部</button>
      </div>
      <div class="sb-chips" data-el="chips"></div>
      <input class="sb-search" data-el="search" placeholder="搜索单元编号或提示词…">
    </div>

    <div class="sb-list" data-el="list"></div>
    <div class="sb-drop">松开导入分镜文档</div>
    <div class="sb-toast" data-el="toast" hidden></div>
  `;

  const el = {};
  root.querySelectorAll("[data-el]").forEach((node) => {
    el[node.dataset.el] = node;
  });

  el.text.value = state.raw;
  renderLog();

  // 徽章显示真实插件版本：旧后端没有 /storyboard/version 时保留占位值
  api
    .fetchApi("/storyboard/version", { cache: "no-store" })
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      if (!data || !data.version) return;
      PANEL_VERSION = `v${data.version} · 接点 · ${BRIDGE_BUILD}`;
      if (el.version) el.version.textContent = PANEL_VERSION;
    })
    .catch(() => {});

  // 上传可能由上一个面板实例发起：重建后把进度接回当前实例
  libraryListener = () => setLibraryStatus();

  // 手动点「运行」也能记录输出视频：优先按历史记录里的输出前缀 / filename_prefix 认镜，
  // 其次用 execution_start 绑定的「排队时的镜」，最后才用最近应用的 appliedUnitId
  const promptUnits = new Map();
  activeShotHooks = {
    start(promptId) {
      if (autoRunning || activeAutoRun || !appliedUnitId) return;
      promptUnits.set(promptId, appliedUnitId);
      if (promptUnits.size > 50) promptUnits.delete(promptUnits.keys().next().value);
    },
    success(promptId) {
      if (autoRunning || activeAutoRun) return;
      const bound = promptUnits.get(promptId) || "";
      promptUnits.delete(promptId);
      const planMode = !!findH3PlanNode(app);
      if (planMode) {
        // H3 计划链式工作流：一次排队会连续生成多段，逐段成片在 output/h3_chains/<run>/ 里，
        // 按 shotId 回填每一镜；不要把最后合成的总片记到某一镜名下
        syncVideosFromOutputs({ silent: true, allowChain: true }).catch(() => {});
      }
      api
        .fetchApi(`/history/${encodeURIComponent(promptId)}`, { cache: "no-store" })
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          const entry = data && data[promptId];
          const videos = collectOutputVideos(entry);
          const units = state.doc ? state.doc.units : [];
          const byHistory = entry ? unitIdFromHistoryEntry(entry, units) : "";
          if (planMode) {
            // 链式分段由 syncVideosFromOutputs 按 shotId 逐段回填；
            // /history 能明确认出是哪一镜的成片时也立刻记上（每镜完成即刷新），
            // 认不出来的是合成总片，不能记到某一镜名下
            if (!videos.length || !byHistory) return;
            const unit = units.find((item) => item.id === byHistory);
            if (!unit) return;
            recordShot(byHistory, { ...videos[0], frames: Number(unit.frames) || 0, at: Date.now() });
            if (!state.applied[byHistory]) state.applied[byHistory] = Date.now();
            state.selected[byHistory] = false;
            delete state.stale[byHistory];
            persist();
            renderList();
            renderOverview();
            renderProgress();
            return;
          }
          if (!videos.length) return;
          const unitId = byHistory || bound || appliedUnitId || "";
          if (!unitId) {
            // 页面刷新后 appliedUnitId 丢了：直接扫输出目录补齐总清单
            syncVideosFromOutputs({ silent: true, allowChain: planMode }).catch(() => {});
            return;
          }
          const boundUnit = units.find((item) => item.id === unitId);
          if (!boundUnit) return;
          recordShot(unitId, {
            ...videos[0],
            frames: Number(boundUnit.frames) || 0,
            at: Date.now(),
          });
          persist();
          // 下一镜卡片上要出现「取上一镜末帧」；总清单的「已生成 N 个成片」也要立刻刷新
          renderList();
          renderOverview();
          renderProgress();
        })
        .catch(() => {});
    },
  };

  function persist() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          raw: state.raw,
          settings: state.settings,
          settingsRev: SETTINGS_REV,
          applied: state.applied,
          stale: state.stale,
          fingerprint: state.fingerprint,
          images: state.images,
          tags: state.tags,
          shots: state.shots,
          videos: state.videos,
          continuity: state.continuity,
          autoNote: state.autoNote || "",
          fight: state.fight,
          verdict: state.verdict,
          log: state.log.slice(-200),
          assetExtra: state.assetExtra,
          assetNames: (state.doc && state.doc.assetNames) || state.assetNames || {},
          continuitySegments:
            state.doc && state.doc.segmentContract
              ? Object.fromEntries(
                  state.doc.units.filter((unit) => unit.continuityFromPrev).map((unit) => [unit.id, true])
                )
              : {},
          attach: state.attach || null,
          attachIssues: state.attachIssues || [],
          unverified: state.unverified || {},
          draftBase: state.draftBase,
          quality: state.quality,
          selected: state.selected,
        })
      );
    } catch (error) {
      /* localStorage 满了也不影响使用 */
    }
  }

  // ---------- 面板日志：记录操作与报错，刷新后仍在 ----------

  const MAX_LOG = 200;

  function logTime(at) {
    const date = new Date(at || Date.now());
    const pad = (value) => String(value).padStart(2, "0");
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function renderLog() {
    if (!el.log) return;
    if (el["log-count"]) el["log-count"].textContent = state.log.length ? `· ${state.log.length} 条` : "";
    el.log.innerHTML =
      state.log
        .map((item) => {
          const kind = ["info", "ok", "err", "warn"].includes(item.kind) ? item.kind : "info";
          return `<div class="sb-log-row ${kind}"><span>${logTime(item.at)}</span>${escapeHtml(item.text || "")}</div>`;
        })
        .join("") || '<div class="sb-hint">还没有记录</div>';
    el.log.scrollTop = el.log.scrollHeight;
  }

  /** 记一条日志，同时输出到浏览器控制台，方便对照服务器终端 */
  function logLine(message, kind = "info") {
    if (!message) return;
    state.log.push({ at: Date.now(), kind, text: String(message) });
    if (state.log.length > MAX_LOG) state.log.splice(0, state.log.length - MAX_LOG);
    persist();
    renderLog();
    const line = `[分镜面板] ${message}`;
    if (kind === "err") console.error(line);
    else if (kind === "warn") console.warn(line);
    else console.info(line);
  }

  function toast(message, kind) {
    if (!message) return;
    el.toast.textContent = message;
    el.toast.className = `sb-toast ${kind || ""}`;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 3200);
    logLine(message, kind === "err" ? "err" : kind === "ok" ? "ok" : kind === "warn" ? "warn" : "info");
  }

  function settings() {
    return state.settings;
  }

  function fillSelect(select, options, selected) {
    const html = ['<option value="">自动</option>']
      .concat(
        options.map(
          (option) => `<option value="${escapeHtml(option.id)}">${escapeHtml(option.label)}</option>`
        )
      )
      .join("");
    select.innerHTML = html;
    select.value = selected && options.some((option) => option.id === String(selected)) ? String(selected) : "";
  }

  function renderNodeSelects() {
    const options = listNodeOptions(app);
    const ids = settings().nodeIds;
    fillSelect(el["node-positive"], options.positive, ids.positive);
    fillSelect(el["node-negative"], options.negative, ids.negative);
    fillSelect(el["node-sampler"], options.sampler, ids.sampler);
    fillSelect(el["node-latent"], options.latent, ids.latent);
  }

  function syncNodeSelects() {
    const ids = settings().nodeIds;
    el["node-positive"].value = ids.positive || "";
    el["node-negative"].value = ids.negative || "";
    el["node-sampler"].value = ids.sampler || "";
    el["node-latent"].value = ids.latent || "";
  }

  function renderSummary() {
    if (!state.doc || !state.doc.units.length) {
      el.summary.textContent = "尚未导入文档";
      return;
    }
    const stats = summarize(state.doc);
    el.summary.textContent = `${state.doc.scenes.length} 场 · ${stats.total} 单元（A ${stats.A} / B ${stats.B} / C ${stats.C}）`;
    const libraryCount = libraryFiles().filter((entry) => !entry.audio).length;
    if (libraryCount) el.summary.textContent += ` · 素材库 ${libraryCount} 张图片`;
  }

  function renderChips() {
    if (!state.doc) {
      el.chips.innerHTML = "";
      return;
    }
    const chips = [
      `<button class="sb-chip ${state.filterScene === "all" ? "active" : ""}" data-scene="all">全部 ${state.doc.units.length}</button>`,
    ];
    for (const scene of state.doc.scenes) {
      chips.push(
        `<button class="sb-chip ${state.filterScene === scene.no ? "active" : ""}" data-scene="${scene.no}">场 ${scene.no}${
          scene.name ? " · " + escapeHtml(scene.name) : ""
        } ${scene.units.length}</button>`
      );
    }
    el.chips.innerHTML = chips.join("");
  }

  function renderTiers() {
    const params = state.doc ? state.doc.params : cloneTierDefaults();
    el.tiers.innerHTML = renderTierTable(params);
  }

  function assetName(code) {
    const names = (state.doc && state.doc.assetNames) || {};
    return names[code] || names[canonicalCode(code)] || "";
  }

  function assetCategory(code) {
    // 提示词包在 08 里声明了类型（角色/服装/道具/场景/风格/其他），以包为准
    const shelf = (state.doc && state.doc.assets) || [];
    const item = shelf.find((entry) => entry.id === canonicalCode(code));
    if (item && item.kind) return item.kind;
    // 没有类型字段时按编号前缀判断（新包约定：S 角色 / C 服装 / P 道具 / E 场景 / A 关系 / V 声音）
    if (/^ST-/.test(code)) return "风格";
    if (/^T-P/i.test(code) || /^P-/.test(code)) return "道具";
    if (/^C-/.test(code)) return "服装";
    if (/^E-/.test(code)) return "场景";
    if (/^A-/.test(code)) return "关系";
    if (/^(V|RA)-/i.test(code)) return "声音";
    if (/^S-/.test(code)) return "角色";
    // 旧手册沿用：R 人物 / G 群像
    if (/^R-/.test(code)) return "人物";
    if (/^G-/.test(code)) return "群像";
    if (/^T-/.test(code)) return "道具";
    return "素材";
  }

  function renderAssets() {
    if (!el.assets) return;
    if (!state.doc || !state.doc.units.length) {
      el.assets.innerHTML = '<div class="sb-hint">导入文档后，这里会列出这一批要用的素材。</div>';
      return;
    }
    const usage = {};
    for (const unit of state.doc.units) {
      for (const code of unit.assets) {
        (usage[code] = usage[code] || []).push(unit.id);
      }
    }
    const codes = Object.keys(usage).sort();
    const rows = codes
      .map((code) => {
        const list = usage[code];
        const local = libraryFiles().filter((entry) => !entry.audio && entryHasCode(entry, code));
        const localEntry = local[0];
        const localText = local.length ? `${localEntry.name}${local.length > 1 ? ` 等 ${local.length} 个` : ""}` : "";
        const noteMark = localEntry && localEntry.note ? "〔提示词〕" : "";
        const tag = state.tags[code] || defaultReferenceTag(code);
        return `<tr>
          <td>${escapeHtml(code)}</td>
          <td>${escapeHtml(assetName(code) || "-")}</td>
          <td>${escapeHtml(assetCategory(code))}</td>
          <td>${list.length}</td>
          <td>${escapeHtml(list.slice(0, 3).join("、"))}${list.length > 3 ? "…" : ""}</td>
          <td>${escapeHtml(localText || "-")}${noteMark}</td>
          <td><input type="text" data-tag="${escapeHtml(code)}" value="${escapeHtml(tag)}" title="提示词里用 @${escapeHtml(tag)} 激活这张参考图"></td>
        </tr>`;
      })
      .join("");
    const unnamed = codes.filter((code) => !assetName(code));
    const libraryCount = libraryFiles().filter((entry) => !entry.audio).length;
    const noteCount = libraryFiles().filter((entry) => entry.note).length;
    const audioInLibrary = libraryFiles().filter((entry) => entry.audio);
    const refCount = findTaggedPictureNodes(app).length;
    const refTargets = taggedReferenceTargets(app);
    const refSlots = referenceImageSlots(app);
    const ruleBridge = findRuleBridge(app);
    el.assets.innerHTML = `
      <div class="sb-hint">共用到 ${codes.length} 个素材。点顶部「素材库」导入母库文件夹（可含子文件夹），文件名里的编号会自动对上；${
        libraryCount ? `当前素材库 ${libraryCount} 张图片${noteCount ? `（${noteCount} 张带提示词）` : ""}。` : "还没导入素材库。"
      }</div>
      <div class="sb-hint" data-el="library-text">${escapeHtml(libraryStatusText())}</div>
      <div class="sb-hint">参考图：${refCount} 张已建节点；参考入口 ${
        refTargets.length
          ? `${refTargets.length} 个（${refTargets.some((item) => item.ref2v) ? "Ref2VA 可用" : "只有校验入口，画面仍需 Ref2VA"}）`
          : "无（当前工作流是纯文生视频）"
      }。</div>
      ${
        refSlots.length
          ? `<div class="sb-hint">素材入口：Ref2V 的 Picture 1-${refSlots.length}。应用每一镜时复用已有的加载窗口填入本镜素材，不会新增窗口。</div>
             <div class="sb-hint">规则窗：${
               ruleBridge
                 ? "已接入（加载图 → 规则窗 → Ref2V），规则文本保存在画布的规则窗节点里"
                 : "还没有规则窗节点；点「接入参考素材」或「应用这一镜」会自动插入并把素材改接进去"
             }。</div>`
          : ""
      }
      <div class="sb-hint">参考图规则保存在画布的「参考图规则桥」节点里；点「运行」时才临时拼进提示词，工作流里的 Plan 前缀不写规则。应用镜头时仍会按人物／服装／道具／场景补上 <Picture N> 的用途说明。</div>
      <div class="sb-hint">素材文件夹里只有图片算素材；与图片同名的 .txt 当作该素材的提示词，会写进镜头里的「参考提示词」，不占参考位。音频文件（mp3/wav/flac/m4a/ogg）不算图片素材，会按文件名里的编号或音色绑定的人名（含英文名）接到 Ref2V 的参考音频位（ref_audios）。</div>
      ${
        audioInLibrary.length
          ? `<div class="sb-hint">参考音频 ${audioInLibrary.length} 个：${escapeHtml(
              audioInLibrary
                .slice(0, 5)
                .map((entry) => entry.name)
                .join("、")
            )}${audioInLibrary.length > 5 ? "…" : ""}（应用这一镜时按素材顺序写入 ref_audio_0..N，多余的清空）</div>`
          : ""
      }
      <div class="sb-hint">同一编号有多张图（多视角，如 R-06_sit / R-06_view_front）会按素材列顺序一起加载；同名变体只取版本号最大的。</div>
      <div class="sb-hint">首尾帧命名：S02-U05_first_v01.png / S02-U05_last_v01.png（旧名 S02-U05_frame.png 当首帧）。同类取版本号最大的，按原图写入 first_frame / last_frame，不抠图。</div>
      <table class="sb-ov">
        <tr><th>编号</th><th>名称</th><th>类别</th><th>镜头数</th><th>用到的镜头</th><th>本地文件</th><th>参考标签</th></tr>
        ${rows}
      </table>
      ${unnamed.length ? `<div class="sb-hint">手册没给名称的编号：${escapeHtml(unnamed.join("、"))}</div>` : ""}
      <div class="sb-hint">点「应用下一镜」时，会用到的素材自动上传到 ComfyUI 的 input 目录并写入加载图像节点。</div>
      <div class="sb-cut">
        <label><input type="checkbox" data-el="cutout" ${settings().cutout ? "checked" : ""}> 白底自动抠图（参考素材建议不勾）</label>
        <label><input type="checkbox" data-el="drop-cn-sound" ${settings().dropCnSound ? "checked" : ""}> 音效段跳过中文（提示词保持纯英文）</label>
        <select data-el="cutout-bg">
          ${["#000000", "#808080", "#00ff00"]
            .map(
              (color) =>
                `<option value="${color}" ${settings().cutoutBg === color ? "selected" : ""}>${
                  { "#000000": "黑底", "#808080": "中灰", "#00ff00": "绿幕" }[color]
                }</option>`
            )
            .join("")}
        </select>
      </div>
      <div class="sb-hint">人物、道具、场景参考默认按原图上传，不做抠图；白色底色由 Plan 前缀里的白底规则处理。只有确实需要透明底时才勾选上面的自动抠图。</div>
      <div class="sb-rule">
        <div class="sb-hint"><b>参考图规则</b>：保存在画布的「参考图规则桥」节点里，点「运行」时面板才临时拼进提示词，工作流里的 Plan 前缀不动。留空或点「默认规则」就用面板内置版本。</div>
        <textarea data-el="rule" spellcheck="false" placeholder="留空 = 使用面板内置规则">${escapeHtml(
          settings().referenceRule || defaultRuleBody(refSlots.length || 9)
        )}</textarea>
        <div class="sb-row">
          <button class="sb-btn" data-act="rule-default">默认规则</button>
          <button class="sb-btn" data-act="rule-write">保存规则</button>
          <span class="sb-hint grow">规则只存在规则桥里；自定义后编号不会再随参考位数量自动改写。</span>
        </div>
      </div>
      <div class="sb-row" style="margin-top:6px">
        <button class="sb-btn" data-act="wire-refs">接入参考素材</button>
        <button class="sb-btn" data-act="upload-assets">上传素材</button>
        <button class="sb-btn" data-act="clear-refs">清空参考位</button>
        <button class="sb-btn" data-act="clear-library">清空素材库</button>
        <span class="sb-hint grow">「清空参考位」会关掉当前工作流里所有参考图/首尾帧加载窗口；「清空素材库」还会移除面板创建的参考图节点。</span>
      </div>
      <div class="sb-row" style="margin-top:6px">
        <span class="sb-hint grow" data-el="local-share-text">本地素材服务：检测中…</span>
        <button class="sb-btn" data-act="local-share-check" title="重新检测运行在本机的本地素材服务">检测</button>
        <button class="sb-btn" data-act="local-share-download" title="下载本地素材服务 zip：解压后右键启动 bat（管理员）">下载本地服务</button>
      </div>
      <div class="sb-row" style="margin-top:4px">
        <input class="sb-local-input" type="text" data-el="local-share-url" value="${escapeHtml(
          settings().localShareUrl || ""
        )}" placeholder="http://127.0.0.1:53318" title="本地素材服务地址（面板在本机回环上访问它）；端口被占用时可改成实际端口" spellcheck="false">
        <input class="sb-local-input" type="text" data-el="local-share-public" value="${escapeHtml(
          settings().localSharePublic || ""
        )}" placeholder="外网地址（可选，如内网穿透 https://xxx）" title="服务器访问本机的外部地址：内网穿透 / 手动端口转发；留空则用服务自动上报的公网 / 内网地址" spellcheck="false">
      </div>
      ${
        libraryFiles().length
          ? `<div class="sb-upload" data-el="upload-progress" hidden>
               <div class="sb-upload-meta">
                 <span class="sb-upload-spin"></span>
                 <span data-el="upload-text">已上传 0 / 0 个</span>
                 <span class="sb-hint grow">图片和音频一起算；切侧栏页不会停，刷新/关页会中断，之后重新选素材库补传</span>
               </div>
               <div class="sb-upload-track"><div class="sb-upload-fill" data-el="upload-fill"></div></div>
             </div>`
          : ""
      }
      <div class="sb-hint">注意：要让参考图真正进入画面，工作流的条件节点必须是 Ref2VA（如 MiniMax H3 Tagged Reference to Video）；纯 ImageToVideo 只能当首帧用。</div>
      ${
        libraryCount
          ? '<div class="sb-hint">素材库会记住文件清单和已上传状态：切页、刷新后不用重新选文件夹；只有尚未上传成功的文件需要重新点「素材库」选文件夹补传。</div>'
          : ""
      }
    `;
    setLibraryStatus();
    setLocalShareStatus(localShareCache.info);
    probeLocalShare()
      .then((info) => setLocalShareStatus(info))
      .catch(() => {});
  }

  function libraryFiles() {
    return libraryStore.files;
  }

  /** 08 的 asset.file 可能用旧编号（S-01 的图叫 R-01_sheet_v01.png），统一走别名 */
  function canonicalCode(code) {
    const alias = (state.doc && state.doc.assetAlias) || {};
    return alias[code] || code;
  }

  function entryHasCode(entry, code) {
    const target = canonicalCode(code);
    return (entry.codes || []).some((item) => item === code || item === target);
  }

  function libraryMatches(unit) {
    return libraryFiles().filter((entry) => {
      if (entry.audio) return false;
      if (entry.frame) return false;
      if (entry.units && entry.units.includes(unit.id)) return true;
      return (unit.assets || []).some((code) => entryHasCode(entry, code));
    });
  }

  /** 本镜要用的参考音频：先按素材列顺序，再按音色绑定（编号或说话人名），最后按镜号命中 */
  function unitAudioPicks(unit) {
    const picks = [];
    const seen = new Set();
    const library = libraryFiles();
    const push = (entry, code = "") => {
      if (!entry || seen.has(entry.path)) return;
      seen.add(entry.path);
      picks.push({ code, entry });
    };
    // 六段式单元包把音色写在「- 音色绑定：」里（V-01 这类编号），不在素材列
    const codes = [
      ...(unit.assets || []),
      ...((unit.audioRefs || []).map((item) => item.code).filter(Boolean)),
    ];
    for (const code of codes) {
      library.filter((entry) => entry.audio && entryHasCode(entry, code)).forEach((entry) => push(entry, code));
    }
    // 新包音色绑定只写说话人名（中文名 / 英文段头）：按名字找 `<名字>_voice.wav`，
    // 英文名经 subject_definitions + 素材绑定反查中文名（匹配逻辑在 parser 里，可单测）
    const audioEntries = library.filter((entry) => entry.audio);
    const voiceAssetNames = (state.doc && state.doc.assetNames) || {};
    (unit.audioRefs || []).forEach((ref) => {
      const name = String((ref && ref.name) || "").trim();
      if (!name) return;
      const hit = matchVoiceEntry(ref, unit, audioEntries, voiceAssetNames);
      if (hit && !seen.has(hit.path)) push(hit, ref.code || "");
    });
    // 最后才按镜号命中
    library.forEach((entry) => {
      if (!entry.audio || seen.has(entry.path)) return;
      if ((entry.units || []).includes(unit.id)) push(entry, (entry.codes || [])[0] || "");
    });
    return picks;
  }

  async function importAssetFolder(fileList, options = {}) {
    const pathOfFile = (file) => file.webkitRelativePath || file._sbPath || file.name;
    const all = Array.from(fileList || []).filter((file) => file && file.name && !file.name.startsWith("."));
    if (!all.length) return;
    // 整包里的 预演 / 坐标卡 是过程稿，选到包根目录时不能当素材收进素材库；
    // 包里有 素材图 / 素材音频 时只收这两个目录
    const packDirsRe = /(^|\/)(素材图|素材音频)\//;
    const nonPreview = all.filter((file) => !PACK_MEDIA_SKIP_RE.test(pathOfFile(file)));
    const hasPackDirs = nonPreview.some((file) => packDirsRe.test(pathOfFile(file)));
    const files = hasPackDirs ? nonPreview.filter((file) => packDirsRe.test(pathOfFile(file))) : nonPreview;
    if (!files.length) return;
    // 只有图片算素材；同名 .txt 是素材的提示词，不占素材位；音频是参考音色
    const imageFiles = files.filter((file) => /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(file.name));
    const noteFiles = files.filter((file) => /\.txt$/i.test(file.name));
    const audioFiles = files.filter((file) => /\.(mp3|wav|flac|m4a|ogg|opus|aac|aiff?)$/i.test(file.name));
    const entries = imageFiles.map((file) => {
      const path = pathOfFile(file);
      fileHandles.set(path, file);
      const frame = parseFrameName(file.name);
      return {
        name: file.name,
        path,
        frame,
        codes: frame ? [] : extractAssetCodes(file.name),
        units: frame ? [frame.unit] : extractUnitIds(file.name),
        image: true,
        note: "",
        uploadedName: "",
        uploadedFrameName: "",
      };
    });
    // 音频素材：文件名里的编号/镜号会用来对到镜头，作为参考音色（ref_audios）
    const audioEntries = audioFiles.map((file) => {
      const path = pathOfFile(file);
      fileHandles.set(path, file);
      const stem = file.name.replace(/\.\w+$/, "");
      return {
        name: file.name,
        path,
        image: false,
        audio: true,
        frame: null,
        role: /(voice|vocal|音色|台词|对白|配音|speech)/i.test(stem) ? "voice" : "audio",
        codes: extractAssetCodes(file.name),
        units: extractUnitIds(file.name),
        note: "",
        uploadedName: "",
        uploadedFrameName: "",
      };
    });
    // 素材图 / 素材音频 分两次选（或先选了旧的）时不能互相覆盖：只替换本次选中了的类型
    const previous = libraryFiles();
    const keptImages = entries.length ? [] : previous.filter((entry) => entry.image);
    const keptAudio = audioEntries.length ? [] : previous.filter((entry) => entry.audio);
    // 读取素材提示词：按同名文件或文件名里的编号挂到对应素材上
    let noteCount = 0;
    for (const noteFile of noteFiles) {
      let text = "";
      try {
        text = String(await noteFile.text()).trim();
      } catch (error) {
        continue;
      }
      if (!text) continue;
      const base = noteFile.name.replace(/\.txt$/i, "");
      const codes = extractAssetCodes(base);
      const targets = entries.filter((entry) => {
        if (entry.name.replace(/\.\w+$/, "") === base) return true;
        return codes.length > 0 && (entry.codes || []).some((code) => codes.includes(code));
      });
      if (!targets.length) continue;
      targets.forEach((entry) => {
        entry.note = entry.note ? `${entry.note}\n${text}` : text;
      });
      noteCount += 1;
    }
    const nextFiles = [...keptImages, ...entries, ...keptAudio, ...audioEntries];
    const keepPaths = new Set(nextFiles.map((entry) => entry.path));
    [...fileHandles.keys()].forEach((key) => {
      if (!keepPaths.has(key)) fileHandles.delete(key);
    });
    libraryStore.files = nextFiles;
    libraryStore.importedAt = Date.now();
    if (librarySync && librarySync.running) librarySync.cancelled = true;
    librarySync = null;
    saveLibraryStore();
    // 换了素材文件夹：丢掉指向旧文件的首帧选择
    const libraryImageNames = nextFiles.filter((entry) => entry.image).map((entry) => entry.name.replace(/\.\w+$/, ""));
    Object.keys(state.images || {}).forEach((unitId) => {
      const base = String(state.images[unitId] || "")
        .split("/")
        .pop()
        .replace(/\.\w+$/, "")
        .replace(/_cut$/i, "");
      if (!libraryImageNames.includes(base)) delete state.images[unitId];
    });
    persist();
    renderAll();
    // 选完文件夹 / 导入压缩包就直接整批传进 ComfyUI input，后面应用镜头只写文件名
    syncLibraryToComfy().catch(() => {});
    const nextImages = nextFiles.filter((entry) => entry.image);
    const nextAudios = nextFiles.filter((entry) => entry.audio);
    const matched = nextImages.filter((entry) => entry.codes.length || entry.units.length).length;
    const frameCount = nextImages.filter((entry) => entry.frame).length;
    const frameText = frameCount ? `，首尾帧 ${frameCount} 个` : "";
    const noteText = noteCount ? `，素材提示词 ${noteCount} 个` : "";
    const audioText = nextAudios.length ? `，参考音频 ${nextAudios.length} 个` : "";
    const fromZip = !!options.fromPack;
    const head = fromZip ? "已从压缩包导入素材" : "素材库";
    if (fromZip) {
      logLine(`已从压缩包导入素材：${nextImages.length} 张图片、${nextAudios.length} 个音频，${matched} 张能对上编号`, "ok");
    }
    // 画布上已经有参考节点时，自动用新素材重建，避免继续显示旧图
    if (state.doc && state.doc.units.length && findTaggedPictureNodes(app).length) {
      toast(`${head}：${nextImages.length} 张图片${audioText}${noteText}${frameText}，${matched} 个能对上编号；正在用新素材重建参考图…`, "ok");
      wireReferences().catch(() => {});
      return;
    }
    toast(`${head}：${nextImages.length} 张图片${audioText}${noteText}${frameText}，${matched} 个能对上编号`, "ok");
  }

  /** 总清单里的勾选状态：没有记录 = 勾选；只有明确取消过才是 false */
  function isPicked(unit) {
    return unit && state.selected[unit.id] !== false;
  }

  /** 总清单里显示的步数：草稿档显示实际会跑的步数，成片档显示面板上填的值（没填按单元档位） */
  function displaySteps(unit) {
    const base = state.draftBase;
    if (!base) return finalStepsValue(unit);
    // 原生 Ref2V 没有采样器步数控件时，步数不受草稿影响
    if (base.native && base.steps == null) return finalStepsValue(unit);
    return draftStepsValue();
  }

  function renderOverview() {
    if (!el.overview) return;
    if (!state.doc || !state.doc.units.length) {
      el.overview.innerHTML = '<div class="sb-hint">导入文档后，这里会列出每一镜的档位与参数。</div>';
      return;
    }
    const pickedCount = state.doc.units.filter(isPicked).length;
    const allPicked = pickedCount === state.doc.units.length;
    const head = `<tr><th class="pick"><input type="checkbox" data-pick="all" title="全选 / 全不选" ${
      allPicked ? "checked" : ""
    }></th><th>编号</th><th>档</th><th>时长</th><th>景别</th><th>步数</th><th>采样器</th><th>shift</th><th>输出前缀</th><th>验收</th><th>成片</th><th>状态</th></tr>`;
    const rows = state.doc.units
      .map((unit) => {
        const params = unit.params || cloneTierDefaults().B;
        const verdict = state.verdict[unit.id];
        const label = verdict === "pass" ? "合格" : verdict === "fail" ? "不合格" : "待检";
        const video = state.videos[unit.id];
        // 状态列：只要这一镜有成片（或已应用过）就算生成完毕，不能因为上游重跑把下游标成未生成
        const done = !!(state.applied[unit.id] || (video && video.filename));
        return `<tr class="${verdict === "fail" ? "fail" : verdict === "pass" ? "pass" : ""}">
          <td class="pick"><input type="checkbox" data-pick="${escapeHtml(unit.id)}" title="取消勾选后全自动跳过这一镜" ${
            isPicked(unit) ? "checked" : ""
          }></td>
          <td>${escapeHtml(unit.id)}</td>
          <td>${escapeHtml(unit.tier)}</td>
          <td>${escapeHtml(unit.durationText || "-")}</td>
          <td>${escapeHtml(unit.shot || "-")}</td>
          <td>${displaySteps(unit)}</td>
          <td>${escapeHtml(params.sampler)}</td>
          <td>${params.shift}</td>
          <td>${escapeHtml(unit.id + "_")}</td>
          <td class="verdict ${verdict || ""}">
            <span class="v-label">${label}</span>
            <button class="ov-btn pass" data-ov="pass" data-id="${escapeHtml(unit.id)}" title="标为合格">✓</button>
            <button class="ov-btn fail" data-ov="fail" data-id="${escapeHtml(unit.id)}" title="标为不合格（只做标记，不影响自动模式）">✗</button>
          </td>
          <td class="video">${
            video && video.filename
              ? `<button class="ov-link" data-ov="watch" data-id="${escapeHtml(unit.id)}" title="在面板里看这一镜的成片">${escapeHtml(
                  video.filename
                )}</button>`
              : "-"
          }</td>
          <td class="${done ? "done" : ""}">${done ? "✓" : ""}</td>
        </tr>`;
      })
      .join("");
    const videoCount = state.doc.units.filter((unit) => state.videos[unit.id]).length;
    const bar = `<div class="sb-ov-bar">
      <button class="sb-btn" data-ov="downloadall" ${videoCount ? "" : "disabled"} title="把清单里已生成的成片打成一个 zip 下载">⬇ 打包下载成片</button>
      <button class="sb-btn" data-ov="sync-videos" title="扫描 ComfyUI 输出目录（含 H3 链式分段）里已生成的成片，把清单里漏记的补回来">↻ 同步成片</button>
      <span class="sb-hint">${videoCount ? `已生成 ${videoCount} 个成片` : "还没有已生成的成片"}</span>
    </div>`;
    el.overview.innerHTML = `${bar}<table class="sb-ov">${head}${rows}</table>`;
  }

  function renderProgress() {
    const units = state.doc ? state.doc.units : [];
    const total = units.length;
    const done = units.filter(
      (unit) => state.applied[unit.id] || (state.videos[unit.id] && state.videos[unit.id].filename)
    ).length;
    const pass = units.filter((unit) => state.verdict[unit.id] === "pass").length;
    const fail = units.filter((unit) => state.verdict[unit.id] === "fail").length;
    const percent = total ? Math.round((done / total) * 100) : 0;
    if (el["progress-text"]) {
      el["progress-text"].textContent = `已做 ${done} / ${total}${
        pass || fail ? ` · 合格 ${pass} · 不合格 ${fail}` : ""
      }`;
    }
    if (el["progress-bar"]) el["progress-bar"].style.width = `${percent}%`;
    if (!el.next) return;
    if (!total) {
      el.next.textContent = "▶ 应用下一镜";
      return;
    }
    // 验收只是人工标记，不参与选镜：下一镜永远按顺序取还没做过的
    const next = visibleUnits().find((unit) => !state.applied[unit.id]);
    el.next.textContent = next ? `▶ 下一镜：${next.id}` : "▶ 这一批做完了";
    renderFrameSelector();
  }

  function nextUnitForFrame() {
    return visibleUnits().find((unit) => !state.applied[unit.id]) || null;
  }

  function renderFrameSelector() {
    if (!el["first-image"]) return;
    const active = nextUnitForFrame();
    const files = state.imageFiles || [];
    const current = active ? state.images[active.id] || "" : "";
    const options = ['<option value="">（不改，沿用当前图）</option>'];
    for (const file of files) {
      options.push(`<option value="${escapeHtml(file)}">${escapeHtml(file)}</option>`);
    }
    if (current && !files.includes(current)) {
      options.push(`<option value="${escapeHtml(current)}">${escapeHtml(current)}</option>`);
    }
    el["first-image"].innerHTML = options.join("");
    el["first-image"].value = current;
    el["frame-label"].textContent = planInfoSafe()
      ? "整链首帧（只作用于第 0 帧）"
      : active
        ? `首帧 ${active.id}`
        : "首帧图";
  }

  function loadImageFiles() {
    fetch("/object_info/LoadImage")
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        const spec =
          data &&
          data.LoadImage &&
          data.LoadImage.input &&
          data.LoadImage.input.required &&
          data.LoadImage.input.required.image;
        const files = Array.isArray(spec) ? spec[0] : null;
        state.imageFiles = Array.isArray(files) ? files.slice() : [];
      })
      .catch(() => {
        state.imageFiles = [];
      })
      .finally(() => renderFrameSelector());
  }

  function planInfoSafe() {
    try {
      return readH3Plan(app);
    } catch (error) {
      return null;
    }
  }

  /** 把素材库里的图片建成 H3 参考图节点，并接到工作流的参考入口 */
  async function wireReferences() {
    if (!state.doc || !state.doc.units.length) {
      toast("先导入分镜文档", "err");
      return;
    }
    // 原生 Ref2V（ref_images.ref_image_N）：直接按当前镜素材顺序填参考位
    const slots = referenceImageSlots(app);
    if (slots.length) {
      const unit = nextUnitForFrame() || visibleUnits()[0] || null;
      if (!unit) {
        toast("分镜里没有可用的单元", "err");
        return;
      }
      const result = await applyReferenceImagesToUnit(unit, slots);
      persist();
      renderAll();
      toast(result.message || "参考位已更新", result.ok ? "ok" : "err");
      return;
    }
    const codes = new Set();
    state.doc.units.forEach((unit) => (unit.assets || []).forEach((code) => codes.add(code)));
    const entries = libraryFiles().filter((entry) => entry.image);
    const pairs = [];
    for (const code of codes) {
      const entry = entries.find((item) => entryHasCode(item, code));
      if (entry) pairs.push({ code, entry });
    }
    if (!pairs.length) {
      toast("素材库里还没有能对上编号的图片", "err");
      return;
    }
    // 先清掉上一批素材留下的参考节点，避免画布/提示词里继续用旧图
    const pruned = pruneReferenceNodes(
      app,
      pairs.map(({ code }) => referenceTagFor(code))
    );
    let okCount = 0;
    const failed = [];
    for (const { code, entry } of pairs) {
      const name = await uploadAsset(entry);
      if (!name) {
        failed.push(code);
        continue;
      }
      const result = ensureTaggedPicture(app, referenceTagFor(code), name);
      if (result.ok) okCount += 1;
      else failed.push(code);
    }
    const wired = wireTaggedReferences(app);
    // 旧参考节点被清掉后，之前写入计划里的 @旧标签也会失效，需要重新逐镜应用
    if (pruned.nodes) {
      state.applied = {};
      state.stale = {};
      state.fingerprint = {};
    }
    persist();
    if (pruned.nodes) renderAll();
    else renderAssets();
    const parts = [];
    if (pruned.nodes) parts.push(`已移除上一批参考图 ${pruned.nodes} 张（请重新逐镜「应用」）`);
    parts.push(`参考图 ${okCount} 张已建立`);
    if (wired.message) parts.push(wired.message);
    if (failed.length) parts.push(`${failed.length} 张失败：${failed.slice(0, 5).join("、")}`);
    toast(parts.join("；"), okCount ? "ok" : "err");
  }

  /** 清空当前工作流里的参考位与首尾帧加载窗口（不动素材库） */
  function clearReferenceSlots() {
    let slots = 0;
    for (const slot of referenceImageSlots(app)) {
      if (clearReferenceSlot(app, slot)) slots += 1;
    }
    let frames = 0;
    if (clearFrameImage(app, "first")) frames += 1;
    if (clearFrameImage(app, "last")) frames += 1;
    const guides = clearKeyframeGuides(app);
    const parts = [];
    if (slots) parts.push(`关闭 ${slots} 个参考位`);
    if (frames) parts.push(`关闭 ${frames} 个首尾帧`);
    if (guides) parts.push(`复位 ${guides} 个关键帧锚点`);
    toast(parts.length ? `已${parts.join("，")}` : "参考位和首尾帧本来就是空的", "ok");
    renderAll();
  }

  /** 清空素材库，并移除面板创建的参考图节点与加载图像 */
  function clearLibraryAndRefs() {
    const removed = removeReferenceNodes(app);
    libraryStore.files = [];
    libraryStore.importedAt = 0;
    librarySync = null;
    state.tags = {};
    state.images = {};
    state.continuity = {};
    fileHandles.clear();
    saveLibraryStore();
    persist();
    renderAll();
    const tail = removed.nodes
      ? `，已移除 ${removed.nodes} 个参考节点${removed.loaders ? `、${removed.loaders} 个加载图像` : ""}`
      : "";
    toast(`已清空素材库${tail}`, "ok");
  }

  /** 当前加载图像节点里的图片名，用于诊断 */
  function currentImageValue() {
    const entry = findImageEntry(app);
    if (!entry) return "无";
    if (entry.kind !== "loader") return `${describeImageEntry(entry)}（未接图）`;
    const widget = (entry.node.widgets || []).find((item) => item && item.name === "image");
    return widget && widget.value ? String(widget.value) : "空";
  }

  /** 素材编号 → 参考标签（用户可在「本批素材」里改） */
  function referenceTagFor(code) {
    return state.tags[code] || defaultReferenceTag(code);
  }

  /** 本镜提示词里要带的 @标签（只有 Ref2VA 才真正把参考图送进画面） */
  function planReferenceTags(unit) {
    const targets = taggedReferenceTargets(app);
    if (!targets.some((target) => target.ref2v)) return [];
    const wired = new Set(
      findTaggedPictureNodes(app).map((node) => {
        const widget = (node.widgets || []).find((item) => item && item.name === "tag");
        return widget ? String(widget.value) : "";
      })
    );
    return (unit.assets || []).map((code) => referenceTagFor(code)).filter((tag) => tag && wired.has(tag));
  }

  const AUTO_PREFIX_MARK = "【分镜面板自动规则】";

  /** 面板内置的参考图规则正文（不含自动标记，编号跟着参考位数量走） */
  function defaultRuleBody(count) {
    const total = Math.max(1, count);
    return [
      "参考图使用规则（全部镜头通用）：",
      `一、编号约定：<Picture 1> 至 <Picture ${total}> 依次对应「图片 1」至「图片 ${total}」；提示词只引用本镜需要的图片，未引用或已停用的参考图不参与构图。`,
      "二、白底规则：人物、服装、群像与道具参考只取主体本身，包括五官、脸型、发型、体型、服装、配饰，以及道具的外形、颜色、材质与磨损；白色底色与四周留白不属于画面，不构成背景，不产生棚拍白光、白色描边或白色轮廓光；主体站在真实光位里，有接触阴影，边缘受环境光包裹。",
      "三、场景例外：场景类参考图整幅使用，提供空间结构、构图、光向与色调，直接作为画面环境；人物与道具参考不得反过来提供背景。",
      "四、跨镜头一致性：同一人物的脸型、五官、发型、服装与配饰保持恒定，同一道具的外形、颜色、材质与磨损保持一致；换镜或换参考图不改变身份与外观。",
      "忽略参考图背景：除场景参考外，参考图的背景、白底、留白与拍摄环境一律不进入画面。",
      `EN: Picture 1-${total} follow the same order. Use the subject only for character, clothing, group and prop references and ignore white backing; use scene references whole for space, composition, light and tone; keep faces, wardrobe and prop wear consistent across shots.`,
    ].join("\n");
  }

  /** 自动生成的全局参考图规则（用户改过就用规则窗口里的内容） */
  function referenceRulePrefix(count) {
    const custom = String(settings().referenceRule || "").trim();
    return `${AUTO_PREFIX_MARK}\n${custom || defaultRuleBody(count)}`;
  }

  /** 解析分镜或应用镜头时，把规则写进规则桥；Plan 里的自动规则清掉（提交时才临时拼） */
  function ensurePlanRulePrefix() {
    const slots = referenceImageSlots(app).length;
    if (!slots) return;
    // 规则桥是规则唯一的存放处
    writeRuleBridgeText(app, referenceRulePrefix(slots));
    const info = planInfoSafe();
    if (!info) return;
    const current = String((info.plan && info.plan.prompt_prefix) || "");
    // 以前写进 Plan 的自动规则，改成只在提交队列时临时拼
    if (current.startsWith(AUTO_PREFIX_MARK)) writePlanPromptPrefix(app, "");
  }

  /** 素材类型：scene / character / clothing / group / prop / other */
  function assetKind(code) {
    const value = String(code || "").toUpperCase();
    if (value.startsWith("S-")) return "scene";
    if (value.startsWith("R-")) return "character";
    if (value.startsWith("C-")) return "clothing";
    if (value.startsWith("G-")) return "group";
    if (value.startsWith("P-") || value.startsWith("T-P") || value.startsWith("T-")) return "prop";
    return "other";
  }

  /** 参考图用途说明的英文版（写进英文提示词时用） */
  const BINDING_KIND_EN = { scene: "scene", character: "character", clothing: "wardrobe", group: "group", prop: "prop" };
  const BINDING_RULE_EN = {
    scene: "use the whole frame for space, composition, light direction and colour.",
    character:
      "use the face, hair, build, wardrobe and accessories only; keep identity and wardrobe constant across shots; the white background must not appear.",
    clothing: "use the cut, colour and accessories only; dress the same person and keep it constant; the white background must not appear.",
    prop: "use shape, colour, material and wear only; keep it identical across shots; the white background must not appear.",
    group: "use each person's face, hair, wardrobe and blocking only; the white background must not appear.",
  };

  /** 本镜每个参考位的用途说明（顺序与实际写入 Picture 的顺序一致） */
  function unitPictureBindings(unit, lang = "zh") {
    const slotCount = referenceImageSlots(app).length;
    if (!slotCount) return [];
    return unitPicturePicks(unit)
      .picks.slice(0, slotCount)
      .map((pick, index) => {
        const label = `<Picture ${index + 1}>`;
        const name = assetName(pick.code) || pick.code;
        const kind = assetKind(pick.code);
        const fileName = String((pick.entry && pick.entry.name) || "");
        if (lang === "en") {
          const kindEn = BINDING_KIND_EN[kind] || "reference";
          const rule = BINDING_RULE_EN[kind] || "take only the subject itself; the white background must not appear.";
          return `${label} is the ${kindEn} reference ${pick.code}${fileName ? ` (${fileName})` : ""}: ${rule}`;
        }
        const kindLabel = { scene: "场景", character: "人物", clothing: "服装", group: "群像", prop: "道具" }[kind] || "素材";
        let rule = "只取主体本身，白色底色不进画面。";
        if (kind === "scene") rule = "整幅使用，提供空间、构图、光向与色调。";
        else if (kind === "prop") rule = "只取道具外形、颜色、材质与磨损，白色底色不进画面，各镜保持一致。";
        else if (kind === "clothing") rule = "只取版型、颜色与配饰，白色底色不进画面，穿在同一人物身上并保持恒定。";
        else if (kind === "group") rule = "只取各人的长相、发型、服装与站位关系，白色底色不进画面。";
        else if (kind === "character") rule = "只取五官、发型、体型、服装与配饰，白色底色不进画面，脸型与服装跨镜恒定。";
        const note = String((pick.entry && pick.entry.note) || "")
          .replace(/\s+/g, " ")
          .trim();
        const noteText = note ? `参考提示词：${note.length > 180 ? `${note.slice(0, 180)}…` : note}` : "";
        return `${label} 为${name}（${pick.code}，${kindLabel}${fileName ? `；${fileName}` : ""}）：${rule}${noteText}`;
      });
  }

  /** 从「对白／音效」栏拆出台词：说话人 + 原句。台词保持原文，用来锁定口型和语言 */
  function unitDialogueLines(unit) {
    const raw = String((unit && (unit.audio || unit.dialogueText)) || "");
    if (!raw) return [];
    const out = [];
    const push = (speaker, text) => {
      const line = String(text || "").replace(/\s+/g, " ").trim();
      // 「雪杖绷紧「格」声」这类拟声不是台词
      if (line.length < 3) return;
      if (out.some((item) => item.text === line)) return;
      const who = String(speaker || "")
        .replace(/^(?:对白|音效|对白／音效|声音|台词)\s*$/, "")
        .trim();
      if (/音效|环境声|环境音|拟声/.test(who)) return;
      out.push({ speaker: who, text: line });
    };
    // 带音频模型的包写成 <d>[Chinese] 台词</d>
    const tagged = /<d>\s*(?:\[[^\]]*\])?\s*([\s\S]*?)<\/d>/gi;
    let match;
    while ((match = tagged.exec(raw))) {
      const body = String(match[1] || "").trim();
      const split = body.match(/^([^：:，,。]{1,12})[：:]\s*(.+)$/);
      push(split ? split[1] : "", split ? split[2] : body);
    }
    if (!out.length) {
      // 说话人：「台词」
      const quoted = /([^：:；;。，,\s]{1,12})?\s*[：:]?\s*「([^」]{1,300})」/g;
      while ((match = quoted.exec(raw))) push(match[1] || "", match[2]);
    }
    return out;
  }

  /** 整片台词是不是中文（缓存：同一份文档只扫一遍） */
  let speaksChineseCache = { doc: null, value: false };
  function docSpeaksChinese() {
    if (!state.doc) return false;
    if (speaksChineseCache.doc === state.doc) return speaksChineseCache.value;
    const value = state.doc.units.some((unit) =>
      unitDialogueLines(unit).some((item) => /[\u4e00-\u9fff]/.test(item.text))
    );
    speaksChineseCache = { doc: state.doc, value };
    return value;
  }

  /** H3 计划里的提示词：只写英文正文（中文留在面板里对照），音效单列一段 */
  function buildPlanPrompt(unit, video = null) {
    const text = String(unit.promptEn || "").trim() || String(unit.promptZh || "").trim();
    const sound = String(unit.soundscape || "").trim();
    // 音效只有中文时：默认照原样写入；勾选「音效段跳过中文」后写纯英文提示词
    const soundUsable = sound && !(settings().dropCnSound && /[\u4e00-\u9fff]/.test(sound));
    // 六段式单元包：正文已经带 subject_definitions / summary / 音效段，原样写入，不再补段落
    const structured = !!unit.structuredPrompt;
    const tags = structured ? [] : planReferenceTags(unit);
    const spoken = unitDialogueLines(unit);
    const lines = structured ? [text] : ["detailed_description:", text];
    if (!structured) {
      if (tags.length) {
        lines.push("", `Reference pictures: ${tags.map((tag) => `@${tag}`).join(" ")}.`);
      } else {
        // 原生 Ref2V：按参考位顺序写明每张图的用途，保持英文
        const bindings = unitPictureBindings(unit, "en");
        if (bindings.length && !/<Picture\s+1>/i.test(text)) lines.push("", ...bindings);
      }
      // 手动从上一镜末帧取的图排在参考图最后一位（已作为清单关键帧出现时不重复挂）
      const picks = unitPicturePicks(unit).picks;
      const extra = continuityExtraFor(unit, picks);
      if (extra) {
        const index = picks.length + 1;
        lines.push(
          "",
          `<Picture ${index}> is ${extra.cropped ? "a cropped detail" : "the last frame"} from the previous shot ${
            extra.code || ""
          }: use it only for the same wardrobe, props, materials, colour and wear; it does not define this shot's framing or background.`
        );
      }
    }
    // 跨镜衔接：上一镜视频接在 ref_videos.ref_video_0
    const joint = unitJoint(unit);
    if (video) {
      if (joint === "cut") {
        lines.push(
          "",
          `<Video 1> is the previous shot ${video.unitId}: use it only for the identity of the characters, their wardrobe and the light source; composition, camera angle and space are rebuilt for this shot.`
        );
      } else {
        // 连续 / 未标注：把上一镜的结束状态也写进去，方便接动作
        const ending = String(unit.jointReference || unit.continuity || "").trim();
        const asciiEnding = ending && !/[\u4e00-\u9fff]/.test(ending) ? ` Previous shot ends with: ${ending}` : "";
        lines.push(
          "",
          `<Video 1> is the previous shot ${video.unitId}: keep the same characters, wardrobe, props, set dressing, light direction and colour grade. Use it only as a continuity reference; this shot's framing, camera angle and action are defined above.${asciiEnding}`
        );
      }
    }
    if (!structured) {
      if (joint === "hard") {
        lines.push(
          "",
          "Do not carry over any frame, composition or lighting layout from the previous shot; rebuild the space, blocking and light from the reference pictures only."
        );
      }
      // 原生 Ref2V 的参考音频按 ref_audios 顺序编号，提示词里要说清「只要音色」
      const audioPicks = unitAudioPicks(unit);
      if (audioPicks.length && !/<Audio\s+1>/i.test(text)) {
        lines.push(
          "",
          ...audioPicks.slice(0, 3).map(
            (pick, index) =>
              `<Audio ${index + 1}> is the voice-timbre reference ${pick.code || pick.entry.name}: keep the vocal identity and timbre only; do not copy its original dialogue or background sound.`
          )
        );
      }
      // 台词必须写进提示词，否则 H3 会照着英文画面描述随口编英语人声
      const mandarin = spoken.some((item) => /[\u4e00-\u9fff]/.test(item.text)) || docSpeaksChinese();
      if (spoken.length) {
        lines.push("", "dialogue:", ...spoken.map((item) => `${item.speaker ? `${item.speaker}：“` : "“"}${item.text}”`));
      } else {
        lines.push("", "dialogue:", "No spoken dialogue in this shot.");
      }
      if (mandarin) {
        lines.push(
          "",
          spoken.length
            ? "Spoken language: Mandarin Chinese (普通话). Say the lines above in Chinese exactly as written; do not translate them into English."
            : "Spoken language: Mandarin Chinese (普通话); no English speech or narration."
        );
      }
      if (soundUsable) lines.push("", "overall_soundscape:", sound);
      lines.push("", "non_diegetic_music:", "No non-diegetic music.");
    }
    return lines.join("\n");
  }

  /** H3 的帧数必须满足 17k+5，最长 3592；按 24fps 从秒数换算，取最接近的一档 */
  function alignedFrames(seconds) {
    const target = Math.min(3592, Math.max(5, Math.round((Number(seconds) || 8) * 24)));
    const down = (((target % 17) - 5) % 17 + 17) % 17;
    const up = down === 0 ? 0 : 17 - down;
    let frames = target;
    if (down !== 0) frames = down <= up ? target - down : target + up;
    if (frames < 5) frames = 5;
    if (frames > 3592) frames = 3592;
    return frames;
  }

  /** 草稿步数：面板上填过就用填的，没填按 DRAFT_STEPS */
  function draftStepsValue() {
    const raw = Math.round(Number(settings().stepsDraft));
    return Number.isFinite(raw) && raw >= 1 ? raw : DRAFT_STEPS;
  }

  /** 成片步数：面板上填过就用填的，没填按单元档位（A/B/C） */
  function finalStepsValue(unit) {
    const raw = Math.round(Number(settings().stepsFinal));
    if (Number.isFinite(raw) && raw >= 1) return raw;
    const fromUnit = Math.round(Number(unit && unit.params && unit.params.steps));
    return Number.isFinite(fromUnit) && fromUnit >= 1 ? fromUnit : 8;
  }

  /** 草稿像素档：面板上填过就用填的，没填按 DRAFT_MEGAPIXELS */
  function draftMegapixelsValue() {
    const raw = Number(settings().mpDraft);
    return Number.isFinite(raw) && raw > 0 ? raw : DRAFT_MEGAPIXELS;
  }

  /** 成片像素档：面板上填过就用填的，没填按 H3_MEGAPIXELS */
  function finalMegapixelsValue() {
    const raw = Number(settings().mpFinal);
    return Number.isFinite(raw) && raw > 0 ? raw : H3_MEGAPIXELS;
  }

  /** 按像素档 + 画面比例算宽高（对齐到 8） */
  function sizeForMegapixels(megapixels, aspectWidth, aspectHeight) {
    const mp = Number(megapixels);
    const aw = Number(aspectWidth) > 0 ? Number(aspectWidth) : 16;
    const ah = Number(aspectHeight) > 0 ? Number(aspectHeight) : 9;
    if (!(mp > 0)) return null;
    const aspect = aw / ah;
    const width = Math.max(64, Math.round(Math.sqrt(mp * 1e6 * aspect) / 8) * 8);
    const height = Math.max(64, Math.round(width / aspect / 8) * 8);
    return { width, height };
  }

  /** 草稿分辨率：宽固定 640，高按原比例对齐到 8（16:9 就是 640×360） */
  function draftSize(width, height) {
    const sourceWidth = Number(width) > 0 ? Number(width) : 1280;
    const sourceHeight = Number(height) > 0 ? Number(height) : 720;
    const w = Math.min(640, Math.max(320, Math.round(sourceWidth / 8) * 8));
    const h = Math.max(192, Math.round((w * sourceHeight) / sourceWidth / 8) * 8);
    return { width: w, height: h };
  }

  function draftTargetSize(draft) {
    // 每次按当前成片尺寸重算，避免旧的草稿尺寸（比如半分辨率）残留在存档里；
    // 面板上手填过草稿像素档时，按手填的像素算
    return sizeForMegapixels(Number(settings().mpDraft), draft.width, draft.height) || draftSize(draft.width, draft.height);
  }

  /** 草稿只在提交队列时替换参数：计划节点与工作流文件都不改 */
  function applyDraftToPayload(payload) {
    const draft = state.draftBase;
    if (!draft || draft.native || !payload || !payload.output) return;
    const planNode = getNodeById(app, draft.nodeId);
    if (!planNode) return;
    const entry = payload.output[String(planNode.id)];
    if (!entry || !entry.inputs) return;
    const size = draftTargetSize(draft);
    entry.inputs.width = size.width;
    entry.inputs.height = size.height;
    try {
      const plan = JSON.parse(entry.inputs.plan_json || "{}");
      for (const shot of plan.shots || []) {
        if (shot && typeof shot === "object") shot.steps = draftStepsValue();
      }
      entry.inputs.plan_json = JSON.stringify(plan);
    } catch (error) {
      /* plan_json 异常时只替换分辨率 */
    }
  }

  /** 规则只存在规则桥里；提交队列时临时拼进 Plan 前缀，工作流里的提示词不动 */
  function applyRulesToPayload(payload) {
    if (!payload || !payload.output) return;
    const rules = String(readRuleBridgeText(app) || "").trim();
    if (!rules) return;
    const planNode = findH3PlanNode(app);
    if (!planNode) return;
    const entry = payload.output[String(planNode.id)];
    if (!entry || !entry.inputs) return;
    try {
      const plan = JSON.parse(entry.inputs.plan_json || "{}");
      const existing = String(plan.prompt_prefix || "");
      if (existing.includes(rules)) return;
      plan.prompt_prefix = existing ? `${rules}\n\n${existing}` : rules;
      entry.inputs.plan_json = JSON.stringify(plan);
    } catch (error) {
      /* plan_json 异常时不动 */
    }
  }

  function installDraftQueueHook() {
    if (typeof api.queuePrompt === "function" && !api.__sbDraftHooked) {
      const original = api.queuePrompt.bind(api);
      api.queuePrompt = function (...args) {
        if (activeDraftPatcher) activeDraftPatcher(args[1]);
        applyRulesToPayload(args[1]);
        return original(...args);
      };
      api.__sbDraftHooked = true;
    }
    activeDraftPatcher = applyDraftToPayload;
  }

  function updateDraftRow() {
    const row = el["draft-row"];
    if (!row) return;
    const info = getPlanResolution(app);
    // 原生 Ref2V 没有计划节点：只要画幅或采样步数可写，也给草稿/成片开关
    const native = info ? null : readResolutionSettings(app);
    const samplerReady = !info && !native ? readSamplerSteps(app) != null : false;
    row.hidden = !info && !native && !samplerReady;
    if (!info && !native && !samplerReady) return;
    const base = state.draftBase;
    // 下拉框反映真实状态：草稿 / 成片
    if (el["draft-select"]) {
      el["draft-select"].value = base ? "draft" : state.quality === "final" ? "final" : "draft";
    }
    // 下拉框后面的步数 / 像素：显示当前档位实际会用的值，改完立即生效
    const firstUnit = state.doc && state.doc.units && state.doc.units.length ? state.doc.units[0] : null;
    const canMp = !!info || !!(native && native.megapixels != null);
    if (el["quality-steps"]) {
      el["quality-steps"].value = String(base ? draftStepsValue() : finalStepsValue(firstUnit));
      el["quality-steps"].disabled = false;
    }
    if (el["quality-mp"]) {
      el["quality-mp"].value = String(base ? draftMegapixelsValue() : finalMegapixelsValue());
      el["quality-mp"].disabled = !canMp;
      el["quality-mp"].title = canMp
        ? "当前档位的像素档；改完按这个值生成（计划链会直接改计划宽高）"
        : "当前工作流没有可写的像素控件";
    }
    if (info) {
      el["draft-text"].textContent = base
        ? `草稿（仅本次运行）${draftTargetSize(base).width}×${draftTargetSize(base).height} · ${draftStepsValue()} 步；成片 ${info.width}×${info.height} · ${finalStepsValue(firstUnit)} 步`
        : `成片 ${info.width}×${info.height} · ${finalStepsValue(firstUnit)} 步`;
      return;
    }
    const finalText = canMp ? `${finalMegapixelsValue()}MP` : "原画幅";
    const draftText = canMp ? `${draftMegapixelsValue()}MP` : "原画幅";
    el["draft-text"].textContent = base
      ? `草稿（仅本次运行）${draftText} · ${draftStepsValue()} 步；成片 ${finalText}`
      : `成片 ${finalText} · ${finalStepsValue(firstUnit)} 步`;
  }

  function enterDraft(silent = false) {
    if (state.draftBase) {
      if (!silent) toast("已经在草稿模式；点「成片」恢复按分镜原分辨率生成", "ok");
      return;
    }
    const info = getPlanResolution(app);
    if (info) {
      const size = draftTargetSize({ width: info.width, height: info.height });
      state.draftBase = {
        nodeId: info.nodeId,
        width: info.width,
        height: info.height,
        draftWidth: size.width,
        draftHeight: size.height,
      };
      state.quality = "draft";
      persist();
      renderPlanRow();
      updateDraftRow();
      renderOverview();
      if (silent) return;
      toast(
        `草稿模式：运行时临时 ${size.width}×${size.height}、${draftStepsValue()} 步；分镜里仍是 ${info.width}×${info.height}，确认后点「成片」`,
        "ok"
      );
      return;
    }
    // 原生 Ref2V：只记录原值，真正降档在写镜时做，画布上的工作流不动
    const native = readResolutionSettings(app);
    const steps = readSamplerSteps(app);
    const transitionStep = readTransitionStep(app);
    if (!native && steps == null) {
      toast("没有识别到画幅或采样步数控件，无法切草稿", "err");
      return;
    }
    state.draftBase = { native: true, megapixels: native ? native.megapixels : null, steps, transitionStep };
    state.quality = "draft";
    persist();
    updateDraftRow();
    renderOverview();
    if (silent) return;
    toast(
      `草稿模式：${native && native.megapixels != null ? `${draftMegapixelsValue()}MP` : "原画幅"}${
        steps != null ? ` · ${draftStepsValue()} 步` : ""
      }；确认后点「成片」`,
      "ok"
    );
  }

  function finishDraft() {
    const base = state.draftBase;
    state.quality = "final";
    if (!base) {
      persist();
      updateDraftRow();
      renderOverview();
      toast("当前已经是成片模式", "ok");
      return;
    }
    if (base.native) {
      // 草稿写镜时把采样步数压到了 DRAFT_STEPS，退出草稿时要还原
      if (base.steps != null) setSamplerSteps(app, base.steps);
      // SelfLift 的 transition_step 草稿档也压过，一并还原
      if (base.transitionStep != null) setTransitionStep(app, base.transitionStep);
      // 草稿档把像素档压到了 DRAFT_MEGAPIXELS，退出时还原到进草稿前的像素档
      if (base.megapixels != null) setResolutionMegapixels(app, base.megapixels);
      state.draftBase = null;
      persist();
      updateDraftRow();
      renderOverview();
      toast(
        `成片模式：${base.megapixels != null ? `${base.megapixels}MP` : "原画幅"}${
          base.steps != null ? ` · ${base.steps} 步` : ""
        }`,
        "ok"
      );
      return;
    }
    // 兼容旧版草稿：如果计划节点被改过，这里恢复成记录值
    const info = getPlanResolution(app);
    if (info && (info.width !== base.width || info.height !== base.height)) {
      setPlanResolution(app, base.width, base.height);
    }
    state.draftBase = null;
    persist();
    renderPlanRow();
    renderOverview();
    toast(`成片模式：按分镜记录的 ${base.width}×${base.height} 生成`, "ok");
  }

  function renderPlanRow() {
    const row = el["plan-row"];
    if (!row) return;
    const info = planInfoSafe();
    if (!info || !info.shots.length) {
      row.hidden = true;
      if (el["frame-row"]) el["frame-row"].hidden = !!findFrameInput(app, "first");
      updateDraftRow();
      return;
    }
    row.hidden = false;
    if (el["frame-row"]) {
      el["frame-row"].hidden = !!findFrameInput(app, "first") || !findImageEntry(app);
    }
    let index = state.planIndex;
    if (index == null || index < 0 || index >= info.shots.length) {
      index = Math.min(Math.max(0, info.active), info.shots.length - 1);
    }
    state.planIndex = index;
    const options = info.shots.map((shot, i) => {
      const id = shot && shot.id ? shot.id : `#${i + 1}`;
      const preview = String((shot && shot.prompt) || "").replace(/\s+/g, " ").slice(0, 26);
      return `<option value="${i}">${escapeHtml(`${i + 1}. ${id}${preview ? " · " + preview : ""}`)}</option>`;
    });
    el["plan-label"].textContent = `H3 计划 ${index + 1}/${info.shots.length}${
      index === info.shots.length - 1 ? "（末镜）" : ""
    }`;
    el["plan-shot"].innerHTML = options.join("");
    el["plan-shot"].value = String(index);
    updateDraftRow();
  }

  function advancePlanAfterApply() {
    const info = planInfoSafe();
    if (!info || info.shots.length <= 1) return;
    state.planIndex = Math.min((state.planIndex == null ? info.active : state.planIndex) + 1, info.shots.length - 1);
    renderPlanRow();
  }

  /** 单元编号统一成 S02-U05（兼容文档里的 2-05 写法） */
  function unitFrameId(unit) {
    const id = String(unit && unit.id ? unit.id : "")
      .trim()
      .toUpperCase();
    const full = /^S(\d{1,2})-U(\d{1,3})$/.exec(id);
    if (full) return `S${full[1].padStart(2, "0")}-U${full[2].padStart(2, "0")}`;
    const legacy = /^(\d{1,2})-(\d{1,3})$/.exec(id);
    if (legacy) return `S${legacy[1].padStart(2, "0")}-U${legacy[2].padStart(2, "0")}`;
    return id;
  }

  /** 本镜的首/尾帧素材（同类型取版本号最大的） */
  function pickUnitFrame(unit, kind) {
    const target = unitFrameId(unit);
    if (!target) return null;
    return (
      libraryFiles()
        .filter((entry) => entry.frame && entry.frame.unit === target && entry.frame.kind === kind)
        .sort((a, b) => b.frame.version - a.frame.version)[0] || null
    );
  }

  /** 帧图按原图上传（不做白底抠图） */
  async function uploadFrameAsset(entry) {
    if (!entry) return null;
    const file = fileHandles.get(entry.path);
    // 同 uploadAsset：上次会话记下的 uploadedFrameName 可能已经不在 input 里
    if (entry.uploadedFrameName && (await reusableInputName(entry.uploadedFrameName, file ? file.size : null))) {
      return entry.uploadedFrameName;
    }
    entry.uploadedFrameName = "";
    if (!file) return null;
    try {
      // 服务器 input 里已有同名同大小的帧图就复用，重选素材库不白传
      if (await reusableInputName(entry.name, file.size)) {
        entry.uploadedFrameName = entry.name;
        return entry.name;
      }
      const form = new FormData();
      form.append("image", file, entry.name);
      form.append("overwrite", "true");
      const response = await api.fetchApi("/upload/image", { method: "POST", body: form });
      if (!response.ok) return null;
      const data = await response.json();
      const name = data && data.name ? (data.subfolder ? `${data.subfolder}/${data.name}` : data.name) : "";
      if (!name) return null;
      entry.uploadedFrameName = name;
      verifiedInput.add(name);
      return name;
    } catch (error) {
      return null;
    }
  }

  /** 把本镜的首/尾帧素材写到工作流的 first_frame / last_frame 输入 */
  async function applyUnitFrames(unit) {
    const hasFirst = !!findFrameInput(app, "first");
    const hasLast = !!findFrameInput(app, "last");
    if (!hasFirst && !hasLast) return { ok: true, message: "" };
    const first = pickUnitFrame(unit, "first");
    const last = pickUnitFrame(unit, "last");
    const parts = [];
    let ok = true;
    for (const [kind, hasInput, pick] of [
      ["first", hasFirst, first],
      ["last", hasLast, last],
    ]) {
      if (!hasInput) continue;
      const label = kind === "first" ? "首帧" : "尾帧";
      if (!pick) {
        if (clearFrameImage(app, kind)) parts.push(`已清空上一镜${label}`);
        continue;
      }
      const name = await uploadFrameAsset(pick);
      if (!name) {
        ok = false;
        parts.push(`${label} ${pick.name} 上传失败`);
        continue;
      }
      const result = writeFrameImage(app, kind, name);
      if (result.ok) parts.push(`${label} ${pick.name} 已写入`);
      else {
        ok = false;
        parts.push(`${label}：${result.message}`);
      }
    }
    if (last && !first) parts.push("缺首帧素材（规则要求首帧未出不开视频）");
    return { ok, message: parts.join("；") };
  }

  /** 本镜要用的素材：同一个编号的多个视角全部带上；同名变体只取版本号最大的 */
  function unitReferenceCodes(unit) {
    const usedFiles = new Set();
    const picks = [];
    for (const code of unit.assets || []) {
      const best = new Map();
      for (const entry of libraryFiles()) {
        if (!entry.image || entry.frame) continue;
        if (!entryHasCode(entry, code)) continue;
        const stem = entry.name.replace(/\.\w+$/, "");
        const versioned = /^(.*)_v(\d{2})$/i.exec(stem);
        const key = versioned ? versioned[1].toLowerCase() : stem.toLowerCase();
        const version = versioned ? Number(versioned[2]) : 0;
        const prev = best.get(key);
        if (!prev || version > prev.version) best.set(key, { entry, version });
      }
      for (const item of best.values()) {
        if (usedFiles.has(item.entry.path)) continue;
        usedFiles.add(item.entry.path);
        picks.push({ code, entry: item.entry });
      }
    }
    return picks;
  }

  /** 参考位是否真的把素材送到了 Ref2V（Set/Get 链看加载窗口，直连看输入口） */
  function slotWired(slot) {
    if (!slot) return false;
    if (slot.setter) return !!(slot.loader && slot.loader.mode === 0);
    return slot.input.link !== null && slot.input.link !== undefined;
  }

  /** 参考位里现在写着的文件名（空 / None 都算没写） */
  function slotValue(slot, name = "image") {
    const loader = slot && slot.loader;
    const widget = loader ? (loader.widgets || []).find((item) => item && item.name === name) : null;
    const value = widget ? String(widget.value || "").trim() : "";
    return /^none$/i.test(value) ? "" : value;
  }

  /** 本镜素材是不是已经按顺序待在各参考位里（重复点「应用这一镜」时用来跳过，不做任何动作） */
  function referenceSlotsMatch(list, picks) {
    if (picks.length > list.length) return false;
    const expected = picks.map((pick) => pick.entry.uploadedName || pick.entry.name);
    return list.every((slot, index) => {
      if (index < expected.length) {
        if (!slotWired(slot) || !slot.loader || slot.loader.mode !== 0) return false;
        return slotValue(slot) === expected[index];
      }
      // 多出来的参考位：桥到 Ref2V 的线保留，但桥入口不能接窗口、窗口里也不能留旧图
      if (slot.bridge) return !slot.loader;
      // Set/Get 链：窗口清空并停用（GetNode 会拿到 None），GetNode → Ref2V 的线不动
      if (slot.setter) return !slotValue(slot) && (!slot.loader || slot.loader.mode === 4);
      if (slot.input.link !== null && slot.input.link !== undefined) return false;
      return !slotValue(slot);
    });
  }

  /** 本镜素材没被用上时，把原因写清楚（否则看起来像「没加载」） */
  function noPickMessage(unit) {
    const codes = unit.assets || [];
    if (!codes.length) return "本镜没有素材，参考位保持为空";
    const images = libraryFiles().filter((entry) => entry.image && !entry.frame).length;
    return images
      ? `本镜素材 ${codes.join("、")} 在素材库里没找到（库里 ${images} 张图，检查文件名里的编号）`
      : `本镜素材 ${codes.join("、")} 还没有素材库：先点顶部「素材库」选文件夹`;
  }

  /** Ref2VA 关键帧锚点（14 清单 kind="关键帧"）：排在普通参考图之后、按数组顺序填 3 个预置槽位 */
  const KEYFRAME_KIND = "关键帧";

  function keyframePicksOf(picks) {
    return (picks || []).filter((pick) => pick && pick.kind === KEYFRAME_KIND);
  }

  function sameLibraryEntry(a, b) {
    if (!a || !b) return false;
    if (a.path && b.path && a.path === b.path) return true;
    const an = String(a.name || "").toLowerCase();
    const bn = String(b.name || "").toLowerCase();
    return !!an && an === bn;
  }

  /** 手动「上一镜末帧」如果已经作为关键帧出现在 14 清单里，不再重复挂第二张 */
  function continuityExtraFor(unit, picks) {
    const extra = continuityPick(unit);
    if (!extra) return null;
    if ((picks || []).some((pick) => sameLibraryEntry(pick.entry, extra.entry))) return null;
    return extra;
  }

  /** 关键帧参数校验：数量 / 槽位 / frameIdx 必须为非负整数且小于本段帧数 */
  function keyframePlanProblem(unit, picks) {
    const keyframes = keyframePicksOf(picks);
    if (!keyframes.length) return "";
    const frames = Number(unit && unit.frames) || Number(unit && unit.nominalFrames) || 0;
    for (const pick of keyframes) {
      const raw = pick.frameIdx;
      const frameIdx = Number(raw);
      if (raw == null || raw === "" || !Number.isInteger(frameIdx) || frameIdx < 0) {
        return `第 ${pick.picture} 张关键帧（${pick.name || pick.code || "未命名"}）的 frameIdx 不是非负整数：${raw}`;
      }
      if (!frames) return `${unit.id} 缺少段帧数，无法校验关键帧 frameIdx`;
      if (frameIdx >= frames) {
        return `第 ${pick.picture} 张关键帧 frameIdx=${frameIdx} 超出本段帧数 ${frames}（需 0 ≤ frameIdx < ${frames}）`;
      }
    }
    if (keyframes.length > 3) {
      return `${unit.id} 有 ${keyframes.length} 个关键帧，超过 3 个预置关键帧锚点槽位；请在画布复制一个 ★关键帧锚点 槽位后再应用`;
    }
    const slots = keyframeGuideSlots(app).filter((slot) => slot.loader && slot.guide);
    if (slots.length < keyframes.length) {
      return `${unit.id} 需要 ${keyframes.length} 个关键帧锚点槽位，但画布上只有 ${slots.length} 个可用的 ★关键帧锚点 槽位（检查工作流是否带 Add Guide 分组）`;
    }
    return "";
  }

  /** 关键帧槽位复位 + 按清单顺序（时间顺序）写入，并回读校验 */
  function applyUnitKeyframes(unit, picks, failedNames = new Set()) {
    const keyframes = keyframePicksOf(picks);
    const slots = keyframeGuideSlots(app).filter((slot) => slot.loader && slot.guide);
    const cleared = clearKeyframeGuides(app);
    if (!keyframes.length) {
      return { ok: true, message: cleared ? "关键帧锚点已全部复位（Bypass）" : "", cleared };
    }
    if (slots.length < keyframes.length) {
      return {
        ok: false,
        message: `${unit.id} 关键帧需要 ${keyframes.length} 个槽位，画布上只有 ${slots.length} 个 ★关键帧锚点 槽位`,
      };
    }
    const failed = [];
    const expected = [];
    keyframes.forEach((pick, index) => {
      const filename = pick.entry.uploadedName || pick.entry.name;
      if (failedNames.has(pick.entry.name)) {
        failed.push(`关键帧图上传失败：${pick.entry.name}`);
        return;
      }
      const result = writeKeyframeGuide(app, slots[index], filename, Number(pick.frameIdx));
      if (!result.ok) {
        failed.push(result.message);
        return;
      }
      expected.push({ slot: slots[index].slot, filename, frameIdx: Number(pick.frameIdx) });
    });
    if (failed.length) return { ok: false, message: failed.slice(0, 3).join("；") };
    const problems = verifyKeyframeGuides(app, expected);
    if (problems.length) {
      return { ok: false, message: `关键帧锚点回读不一致：${problems.slice(0, 3).join("；")}` };
    }
    const mapping = keyframes
      .map(
        (pick, index) =>
          `锚点${slots[index].slot + 1} ← ${pick.name || pick.code || ""} ${
            pick.entry.uploadedName || pick.entry.name
          }（frame ${pick.frameIdx}）`
      )
      .join("；");
    logLine(`关键帧 ${unit.id}：${mapping}`, "info");
    return { ok: true, message: `关键帧锚点 ${keyframes.length} 个：${mapping}`, cleared };
  }

  /** 提交前回读关键帧槽位：本单元该用的槽位要对，其余槽位要清空并 Bypass */
  function verifyUnitKeyframes(unit, picks) {
    const keyframes = keyframePicksOf(picks);
    if (!keyframes.length) return verifyKeyframeGuides(app, []);
    const slots = keyframeGuideSlots(app).filter((slot) => slot.loader && slot.guide);
    if (slots.length < keyframes.length) {
      return [`关键帧需要 ${keyframes.length} 个槽位，画布上只有 ${slots.length} 个 ★关键帧锚点 槽位`];
    }
    const expected = keyframes.map((pick, index) => ({
      slot: slots[index].slot,
      filename: pick.entry.uploadedName || pick.entry.name,
      frameIdx: Number(pick.frameIdx),
    }));
    return verifyKeyframeGuides(app, expected);
  }

  /** 文档顺序里的上一段（跨场也算「上一段成片」） */
  function previousUnitAny(unit) {
    const units = state.doc ? state.doc.units : [];
    const at = units.findIndex((item) => item.id === (unit && unit.id));
    return at > 0 ? units[at - 1] : null;
  }

  /** 调后端 ffmpeg 从上一段成片抽关键帧：返回 { ok, data, source } */
  async function extractKeyframePicture(unit, pic, variant = "") {
    const prev = previousUnitAny(unit);
    if (!prev) {
      return {
        ok: false,
        code: "prev_not_ready",
        message: `${unit.id} 是第一段，没有上一段成片可抽帧（${pic.file || pic.name || "关键帧"}）`,
      };
    }
    const shot = state.shots[prev.id] || state.videos[prev.id];
    if (!shot || !shot.filename) {
      return {
        ok: false,
        code: "prev_not_ready",
        message: `上一段 ${prev.id} 还没有成片，无法自动抽取关键帧 ${pic.file || pic.name || ""}`,
      };
    }
    const body = {
      filename: shot.filename,
      subfolder: shot.subfolder || "",
      type: shot.type || "output",
      unit: unit.id,
      shot: Number(pic.shot) || Number(unit.shotFrom) || 0,
      role: pic.role || "keyframe",
      // source=prev_tail 时服务端抽上一段成片的最后一帧
      source: pic.source || "",
      frameIdx: pic.frameIdx == null ? 0 : Number(pic.frameIdx),
      timeSec: pic.timeSec == null ? 0 : Number(pic.timeSec),
      file: pic.file || "",
      // 同一镜同一 role 有多张关键帧时加后缀，避免互相覆盖
      variant: variant || "",
    };
    let response;
    try {
      response = await api.fetchApi("/storyboard/keyframe/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (error) {
      return {
        ok: false,
        code: "request_failed",
        message: `关键帧抽帧请求失败：${error && error.message ? error.message : error}`,
      };
    }
    if (response.status === 404) {
      return {
        ok: false,
        code: "api_unavailable",
        message: "后端不支持关键帧自动抽帧接口（请更新插件并重启 ComfyUI）",
      };
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || !data.ok || !data.name) {
      return {
        ok: false,
        code: (data && data.code) || (response.ok ? "" : "http_error"),
        message: (data && data.message) || `关键帧抽帧失败（HTTP ${response.status}）`,
      };
    }
    return {
      ok: true,
      data,
      source: {
        unitId: prev.id,
        filename: shot.filename,
        frameIdx: Number(data.frameIdx),
        tail: !!data.tail,
      },
    };
  }

  /** 把后端抽出来的关键帧登记成素材库条目（绑定清单里的 file basename，uploadedName 指服务器 keyframes/ 文件） */
  function registerExtractedKeyframe(unit, pic, data, sourceMeta = null) {
    const name = String(pic.file || data.file || data.name || "")
      .replace(/\\/g, "/")
      .split("/")
      .pop();
    const modeText = data.tail ? "上一段尾帧" : `第 ${data.frameIdx} 帧`;
    const entry = {
      name,
      path: `extracted:${unit.id}:${pic.index}:${data.name}`,
      image: true,
      audio: false,
      frame: false,
      codes: [],
      units: [],
      note: `自动抽帧：${data.source || "上一段成片"} ${modeText}（${pic.role || "关键帧"}）`,
      uploadedName: data.name,
      uploadedFrameName: "",
      extracted: true,
      extractedFrom: sourceMeta
        ? { unitId: sourceMeta.unitId, filename: sourceMeta.filename, frameIdx: sourceMeta.frameIdx, tail: sourceMeta.tail }
        : null,
    };
    libraryStore.files = [entry, ...libraryStore.files.filter((item) => !(item && item.name === name && item.extracted))];
    verifiedInput.add(data.name);
    sha1Cache.delete(data.name);
    saveLibraryStore();
    persist();
    return entry;
  }

  /**
   * 关键帧锚点准备：14 清单里 kind=关键帧 的 file 在素材库 / 服务器都没有时，
   * 调后端 ffmpeg 从上一段成片抽对应帧到 input/keyframes/KF_<shot>_<role>.png。
   */
  async function prepareKeyframesForUnit(unit) {
    if (!state.attach || !unit) return { ok: true, extracted: 0 };
    const attachKey = unit.segment
      ? String(Number(unit.segment))
      : String(Number((unitShotNumbers(unit) || [])[0] || 0));
    // 清单本身结构有错（例如 frameIdx 非法）时由后续 blocked 处理，不在这里调用 ffmpeg
    if (state.attach.broken && state.attach.broken[attachKey]) return { ok: true, extracted: 0 };
    const pictures = manifestPictures(unit) || [];
    const keyframes = pictures.filter((pic) => pic && pic.kind === KEYFRAME_KIND);
    if (!keyframes.length) return { ok: true, extracted: 0 };
    // 校验放在抽帧之前：frameIdx 越界 / 超过 3 个槽位时直接拒绝，不浪费 ffmpeg 也不改工作流
    const earlyProblem = keyframePlanProblem(
      unit,
      keyframes.map((pic) => ({
        kind: KEYFRAME_KIND,
        picture: pic.index,
        name: pic.file || pic.name || "",
        code: pic.assetId || "",
        frameIdx: pic.frameIdx,
      }))
    );
    if (earlyProblem) return { ok: false, message: earlyProblem };
    const keyCounts = new Map();
    keyframes.forEach((pic) => {
      const key = `${Number(pic.shot) || 0}|${pic.role || "keyframe"}`;
      keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
    });
    let extracted = 0;
    for (const pic of keyframes) {
      const file = String(pic.file || "").trim();
      if (!file) continue;
      let entry = findPictureEntry(pic, libraryFiles());
      if (entry && entry.extracted) {
        // 之前抽过：上游成片没换、服务器 input 文件还在就直接用；被清掉或已失效就重抽
        if (!entry.extractedDirty && entry.uploadedName && (await reusableInputName(entry.uploadedName))) continue;
        entry = null;
      } else if (entry) {
        // 素材库里有真实文件：交给原上传流程，不拿 ffmpeg 顶替
        continue;
      } else if (await inputFileExists(file)) {
        // 服务器 input 已经有这个文件（只是素材库里没有条目）：直接登记复用
        const name = file.replace(/\\/g, "/").split("/").pop();
        const serverEntry = {
          name,
          path: `server:${file}`,
          image: true,
          audio: false,
          frame: false,
          codes: [],
          units: [],
          note: "服务器 input 已有该关键帧文件",
          uploadedName: file,
          uploadedFrameName: "",
          extracted: false,
          serverProvided: true,
        };
        libraryStore.files = [
          serverEntry,
          ...libraryStore.files.filter((item) => !(item && item.name === name && item.serverProvided)),
        ];
        verifiedInput.add(file);
        saveLibraryStore();
        persist();
        continue;
      }
      const sameKey = `${Number(pic.shot) || 0}|${pic.role || "keyframe"}`;
      const variant = (keyCounts.get(sameKey) || 0) > 1 ? `f${Number(pic.frameIdx) || 0}` : "";
      const result = await extractKeyframePicture(unit, pic, variant);
      if (!result.ok) {
        const prev = previousUnitAny(unit);
        return {
          ok: false,
          code: result.code,
          message: `${unit.id} 关键帧 ${file}${prev ? `（上一段 ${prev.id}）` : ""}：${result.message}`,
        };
      }
      registerExtractedKeyframe(unit, pic, result.data, result.source);
      extracted += 1;
      const roleText = pic.role === "first" ? "首帧" : pic.role === "last" ? "尾帧" : "关键帧";
      const modeText = result.source.tail ? "尾帧" : `第 ${result.data.frameIdx} 帧`;
      logLine(
        `${unit.id} 自动抽帧关键帧 ${file} → ${result.data.name}（上一段 ${result.source.unitId} 成片 ${result.source.filename} ${modeText}，${roleText}）`,
        "info"
      );
    }
    return { ok: true, extracted };
  }

  /**
   * 自动模式开跑前：把选中单元里缺的关键帧尽量一次抽好。
   * deferDependent=true 时，上一段也在本次自动队列里（会先生成新成片）的单元先跳过，
   * 避免拿旧的 / 已被清理的上一段成片抽帧，等应用到该段时再抽。
   */
  async function prepareKeyframesForUnits(units, options = {}) {
    const list = units || [];
    const order = new Map(list.map((unit, index) => [unit.id, index]));
    const failures = [];
    const deferred = [];
    let extracted = 0;
    for (const unit of list) {
      if (options.deferDependent) {
        const prev = previousUnitAny(unit);
        if (
          prev &&
          order.has(prev.id) &&
          order.get(prev.id) < order.get(unit.id) &&
          (manifestPictures(unit) || []).some((pic) => pic && pic.kind === KEYFRAME_KIND)
        ) {
          deferred.push(unit.id);
          continue;
        }
      }
      const result = await prepareKeyframesForUnit(unit);
      if (!result.ok) failures.push(result.message);
      else extracted += result.extracted || 0;
    }
    return { failures, extracted, deferred };
  }

  /** 原生 Ref2V：把本镜素材按顺序写进 Picture 1..N，多余参考位断开 */
  async function applyReferenceImagesToUnit(unit, slots) {
    let list = slots || referenceImageSlots(app);
    if (!list.length) return { ok: true, message: "工作流里没有 Ref2V 参考位（Picture）" };
    // 13 与 14 对不上（混包 / 错位）：不许按清单挂图，也不许退回猜
    if (state.attach && state.attachIssues && state.attachIssues.length) {
      return {
        ok: false,
        message: `13 与 14 不是同一包：${state.attachIssues.slice(0, 2).join("；")}${
          state.attachIssues.length > 2 ? "…" : ""
        }；整包重新导入 13 + 14`,
      };
    }
    // 关键帧锚点缺图时先让后端从上一段成片自动抽帧（成功后会登记成素材库条目）
    const preparedFrames = await prepareKeyframesForUnit(unit);
    if (!preparedFrames.ok) return { ok: false, message: preparedFrames.message };
    // 有 14 挂图清单就照表挂：数组顺序就是挂图顺序，张数以清单为准
    const plan = unitPicturePicks(unit);
    if (plan.blocked) return { ok: false, message: plan.blocked };
    if (plan.missing.length) {
      const holes = plan.missing
        .map((item) => `第 ${item.picture} 张缺图 ${item.file || item.code || "（清单没写文件名）"}`)
        .join("；");
      return { ok: false, message: `挂图清单对不上素材库：${holes}；补齐后再应用（本次没有改动工作流）` };
    }
    const picks = plan.picks;
    // 提示词里的 <Picture k> 不能超过本镜实际挂图数量，越界会让模型读到空图位
    const refs = String(unit.promptEn || "").match(/<Picture\s+(\d+)>/g) || [];
    const overflow = refs.map((item) => Number(item.replace(/\D/g, ""))).filter((no) => no > picks.length);
    if (overflow.length) {
      return {
        ok: false,
        message: `提示词引用了 <Picture ${Math.max(...overflow)}>，但本镜只挂 ${picks.length} 张图${
          plan.manifest ? "（14 挂图清单）" : "（素材编号）"
        }；先补齐素材`,
      };
    }
    if (picks.length > 9) {
      return { ok: false, message: `本镜要挂 ${picks.length} 张图，超过 Ref2V 的 9 个参考位` };
    }
    // 关键帧锚点参数校验：超过 3 个槽位 / frameIdx 越界都在改动工作流之前中止
    const keyframeProblem = keyframePlanProblem(unit, picks);
    if (keyframeProblem) return { ok: false, message: keyframeProblem };
    // 手动取的上一镜末帧排在参考图最后一位；若该图已经作为关键帧在清单里，不重复挂第二张
    const extra = continuityExtraFor(unit, picks);
    if (extra && picks.length >= 9) {
      logLine(`${unit.id} 已挂 9 张图，衔接帧 ${extra.entry.name} 没接入（参考位满了）`, "warn");
    } else if (extra) {
      picks.push(extra);
    }
    if (picks.length > list.length) list = ensureReferenceSlots(app, picks.length);
    // 素材连接参考条件必须经过规则桥（没有就自动插入并改接）
    list = routeReferenceSlotsThroughBridge(app);
    writeRuleBridgeText(app, referenceRulePrefix(Math.max(1, list.length)));
    // 本镜素材已经全部待在对的参考位里：重复点击不再清空、不再上传。
    // 但参考位里的文件名可能是上一次会话留下的，容器重启后文件已经不在 input：
    // 先确认一遍（每个名字一次 HEAD），确认不了就走重新上传的流程
    let stale = false;
    for (const pick of picks) {
      const expected = pick.entry.uploadedName || pick.entry.name;
      const file = fileHandles.get(pick.entry.path);
      if (!(await reusableInputName(expected, file ? file.size : null))) {
        stale = true;
        break;
      }
    }
    if (!stale && referenceSlotsMatch(list, picks)) {
      // 已就位也要清一遍游残留：上一镜的游离加载窗口不能留图
      const keptLoaders = list.slice(0, picks.length).map((slot) => slot.loader);
      logPurged(purgeStrayReferenceImages(app, keptLoaders.filter(Boolean)));
      const keyframe = applyUnitKeyframes(unit, picks);
      if (!keyframe.ok) return { ok: false, message: keyframe.message };
      const mismatches = await verifyReferenceSlots(picks);
      if (mismatches.length) {
        return { ok: false, message: `回读不一致：${mismatches.slice(0, 3).join("；")}；已中止，请检查素材库` };
      }
      const mapping = pictureMapping(picks);
      if (picks.length) logLine(`挂图 ${unit.id}：${mapping}`, "info");
      const parts = [];
      markPictureVerify(unit, plan.manifest, parts);
      if (keyframe.message) parts.push(keyframe.message);
      return {
        ok: true,
        message: [picks.length ? `本镜素材 ${picks.length} 张已在参考位里，未重复加载` : noPickMessage(unit), ...parts]
          .filter(Boolean)
          .join("；"),
      };
    }
    // 记住每个位置原来接的加载窗口，写入时原地复用（不新增窗口）
    const previousLoaders = list.map((slot) => slot.loader || null);
    const used = Math.min(picks.length, list.length);
    const parts = [`本镜素材 ${picks.length} 张 / 参考位 ${list.length} 个`];
    let filled = 0;
    let kept = 0;
    let created = 0;
    let offline = 0;
    const failed = [];
    // 逐位比对：已经对上的窗口原地不动，只处理新增或变了的素材
    for (let index = 0; index < used; index += 1) {
      const slot = list[index];
      const expected = picks[index].entry.uploadedName || picks[index].entry.name;
      const loader = slot.loader;
      if (loader && loader.mode === 0 && slotValue(slot) === expected && slotWired(slot)) {
        kept += 1;
        filled += 1;
        continue;
      }
      const name = await uploadAsset(picks[index].entry);
      if (!name) {
        if (!picks[index].entry.uploadedName && !fileHandles.has(picks[index].entry.path)) offline += 1;
        failed.push(picks[index].entry.name);
        continue;
      }
      let result;
      try {
        result = ensureReferenceImage(app, list[index], name, previousLoaders[index]);
      } catch (error) {
        result = { ok: false, message: "写入参考位失败" };
      }
      if (result.ok) {
        filled += 1;
        if (result.created) created += 1;
      } else {
        failed.push(picks[index].entry.name);
      }
    }
    // 只保留写上了素材的窗口：规则桥上 Picture (picks.length+1) 起的入口全部断开
    const clearResult = await clearPictureSlotsFrom(app, picks.length);
    let cleared = clearResult.cleared;
    // 用几个开几个：picks.length 之后的位置不管直连还是过桥，一律断开并停用加载窗口
    for (const slot of referenceImageSlots(app)) {
      if (slot.index < picks.length) continue;
      try {
        if (clearReferenceSlot(app, slot)) cleared += 1;
      } catch (error) {
        /* 单路失败不影响其它路 */
      }
    }
    // 需要却没写对的位也断开，避免串用上一镜的图
    for (const slot of referenceImageSlots(app)) {
      if (slot.index >= picks.length) continue;
      const pick = picks[slot.index];
      const expected = pick ? pick.entry.uploadedName || pick.entry.name : "";
      if (expected && slotValue(slot) === expected) continue;
      try {
        if (clearReferenceSlot(app, slot)) cleared += 1;
      } catch (error) {
        /* 单路失败不影响其它路 */
      }
    }
    // 断开只在 9 个窗口 ↔ 规则桥之间做；再补一遍「规则桥 → Ref2V」，保证这条链一直完整
    routeReferenceSlotsThroughBridge(app);
    // 本镜没用到的加载窗口 / 参考图节点（含连线已断、图还留在里面的游离节点）清空并 Bypass
    const keptLoaders = referenceImageSlots(app)
      .filter((slot) => slot.index < picks.length)
      .map((slot) => slot.loader)
      .filter(Boolean);
    const purged = purgeStrayReferenceImages(app, keptLoaders);
    logPurged(purged);
    const idle = pruneIdleLoaders(app);
    // Ref2VA 关键帧锚点：清空上一镜槽位，按清单顺序写当前镜关键帧（frame_idx + 选图）
    const keyframe = applyUnitKeyframes(unit, picks, new Set(failed));
    if (!keyframe.ok) {
      parts.push(keyframe.message);
      return { ok: false, message: parts.join("；") };
    }
    if (keyframe.message) parts.push(keyframe.message);
    // 提交前回读：9 个参考位逐位核对（清单给了 sha1 再比 sha1），和清单不一致就不许排队
    const mismatches = await verifyReferenceSlots(picks);
    if (kept) parts.push(`沿用 ${kept} 张`);
    const written = filled - kept;
    if (written) parts.push(`写入 ${written} 张`);
    if (cleared) parts.push(`关闭 ${cleared} 个用不到的参考位`);
    if (clearResult.left) parts.push(`还有 ${clearResult.left} 根多余连线没断开`);
    if (idle) parts.push(`清空 ${idle} 个未使用的加载窗口`);
    if (purged.cleared || purged.bypassed) {
      parts.push(`清掉游离参考图 ${purged.cleared} 张、停用 ${purged.bypassed} 个节点`);
    }
    if (failed.length) parts.push(`失败 ${failed.length} 张：${failed.slice(0, 3).join("、")}`);
    if (offline) parts.push("素材文件不在当前会话（刷新过页面），重新点一次「素材库」选文件夹即可");
    if (created) parts.push(`新建 ${created} 个加载窗口（画布上没有可复用的空闲窗口）`);
    if (picks.length > list.length) {
      parts.push(`参考位只有 ${list.length} 个，第 ${list.length + 1} 张起的素材没接上`);
    }
    if (mismatches.length) {
      parts.push(`回读不一致：${mismatches.slice(0, 3).join("；")}`);
      return { ok: false, message: parts.join("；") };
    }
    if (picks.length) logLine(`挂图 ${unit.id}：${pictureMapping(picks)}`, "info");
    markPictureVerify(unit, plan.manifest, parts);
    return { ok: filled > 0 || !picks.length, message: parts.join("；") };
  }

  /** 缺 14 时按素材编号挂的图：卡片标红「未校验」；有清单校验通过就清掉 */
  function markPictureVerify(unit, manifest, parts) {
    if (manifest) {
      if (state.unverified[unit.id]) delete state.unverified[unit.id];
    } else {
      state.unverified[unit.id] = Date.now();
      parts.push("未校验：缺 14 挂图清单，图位按素材编号猜的");
    }
    persist();
  }

  /** 清理游离参考图节点的日志（节点号 / 类型 / 原图） */
  function logPurged(purged) {
    if (!purged || !Array.isArray(purged.nodes) || !purged.nodes.length) return;
    const head = purged.nodes
      .slice(0, 4)
      .map((item) => `#${item.id} ${item.type}${item.image ? `（${item.image}）` : ""}`);
    logLine(
      `清理游离参考图 ${purged.nodes.length} 个：${head.join("、")}${purged.nodes.length > 4 ? "…" : ""}（已清图并 Bypass）`,
      "info"
    );
  }

  /** 参考位回读：逐位核对文件名（清单给了 sha1 再比服务器文件的 sha1），不一致就不许排队 */
  async function verifyReferenceSlots(picks) {
    const slots = referenceImageSlots(app).map((slot) => ({
      index: slot.index,
      value: slotValue(slot),
      mode: slot.loader ? slot.loader.mode : null,
    }));
    const expected = picks.map((pick) => pick.entry.uploadedName || pick.entry.name);
    const problems = compareReferenceSlots(expected, slots).map((item) => {
      if (item.kind === "missing") return `第 ${item.index + 1} 位没有参考位`;
      if (item.kind === "value") return `第 ${item.index + 1} 位是「${item.actual || "空"}」，应为「${item.expected}」`;
      if (item.kind === "mode") return `第 ${item.index + 1} 位的加载窗口没启用`;
      if (item.kind === "residual") return `第 ${item.index + 1} 位残留「${item.actual}」`;
      return `第 ${item.index + 1} 位加载窗口没停用`;
    });
    // 清单给了 sha1 的图才去服务器上算（同名文件缓存一次）；抠图后的 _cut.png 内容必然不同，不比
    let sha1Warned = 0;
    for (let index = 0; index < picks.length; index += 1) {
      const pick = picks[index];
      if (!pick.sha1) continue;
      const name = pick.entry.uploadedName || pick.entry.name;
      if (/_cut\.png$/i.test(name)) continue;
      const actual = await serverFileSha1(name);
      if (!actual || actual.toLowerCase() === String(pick.sha1).toLowerCase()) continue;
      // 14 清单的 sha1 是对出包端 plates/ 源图算的；新交付包把最终素材图放进 素材图/，
      // 两者可能不是同一张（如 EP2 的 E-11）。以素材库文件为准：只有服务器文件和本地素材对不上才拦
      const local = await localFileSha1(pick.entry);
      if (local && local.toLowerCase() !== actual.toLowerCase()) {
        problems.push(`第 ${index + 1} 位 sha1 不一致：服务器上的 ${name} 与本地素材不是同一张`);
      } else if (sha1Warned < 3) {
        sha1Warned += 1;
        logLine(
          `提示：${name} 与 14 清单 sha1 不一致（清单按出包端 plates/ 计算，交付包 素材图/ 是最终版），已按素材库文件挂图`,
          "warn"
        );
      }
    }
    return problems;
  }

  /** 素材库当前文件（本次会话选进来的 File）的 SHA-1；拿不到返回空串 */
  async function localFileSha1(entry) {
    const file = entry ? fileHandles.get(entry.path) : null;
    if (!file) return "";
    if (!(typeof crypto !== "undefined" && crypto.subtle && typeof crypto.subtle.digest === "function")) return "";
    try {
      const digest = await crypto.subtle.digest("SHA-1", await file.arrayBuffer());
      return Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
    } catch (error) {
      return "";
    }
  }

  /** 一行回执：Picture 1 ← S-01 S-01_sheet_v01.png */
  function pictureMapping(picks) {
    return picks
      .map((pick, index) => `Picture ${index + 1} ← ${pick.code || "-"} ${pick.entry.uploadedName || pick.entry.name}`)
      .join("；");
  }

  /** 原生 Ref2V：把本镜的参考音频按顺序写到 ref_audios.ref_audio_0..N，多余的断开 */
  async function applyUnitAudio(unit) {
    const slots = referenceAudioSlots(app);
    if (!slots.length) return { ok: true, message: "" };
    const picks = unitAudioPicks(unit);
    if (!picks.length) {
      const cleared = clearAudioSlotsFrom(app, 0);
      return { ok: true, message: cleared ? `已清空上一镜的 ${cleared} 个参考音频` : "" };
    }
    const limit = Math.min(picks.length, slots.length);
    const parts = [];
    const failed = [];
    let written = 0;
    let offline = 0;
    for (let index = 0; index < limit; index += 1) {
      const name = await uploadAsset(picks[index].entry);
      if (!name) {
        if (!picks[index].entry.uploadedName && !fileHandles.has(picks[index].entry.path)) offline += 1;
        failed.push(picks[index].entry.name);
        continue;
      }
      const result = ensureReferenceAudio(app, index, name);
      if (result.ok) written += 1;
      else failed.push(picks[index].entry.name);
    }
    const cleared = clearAudioSlotsFrom(app, limit);
    if (written) parts.push(`参考音频 ${written} 个已接上`);
    if (cleared) parts.push(`关闭 ${cleared} 个用不到的音频位`);
    if (failed.length) parts.push(`音频失败：${failed.slice(0, 2).join("、")}`);
    if (offline) parts.push("音频文件不在当前会话，重新点一次「素材库」选文件夹即可");
    if (picks.length > slots.length) parts.push(`参考音频位只有 ${slots.length} 个`);
    return { ok: !failed.length, message: parts.join("；") };
  }

  /** 同场的前一镜（跨场不接，避免把上一场的环境带进新场） */
  function previousUnit(unit) {
    const units = state.doc ? state.doc.units : [];
    const at = units.findIndex((item) => item.id === unit.id);
    if (at <= 0) return null;
    const prev = units[at - 1];
    return prev && prev.scene === unit.scene ? prev : null;
  }

  /** 本镜手动从上一镜末帧取的图（卡片上的「取上一镜末帧」） */
  function continuityPick(unit) {
    // 硬切禁止沿用上一镜画面，连末帧也不接
    if (unitJoint(unit) === "hard") return null;
    const saved = state.continuity[unit.id];
    if (!saved || !saved.name) return null;
    const entry = libraryStore.files.find((item) => item.name === saved.name);
    if (!entry) return null;
    return { code: saved.from || "", entry, continuity: true, cropped: !!saved.cropped };
  }

  // 接点：连续（可参考上一镜）/ 切换（只借身份）/ 硬切（完全重锚）/ 未标注
  const JOINT_LABEL = { cont: "连续", cut: "切换", hard: "硬切", unknown: "未标注" };
  const JOINT_HINT = {
    cont: "可把上一镜尾帧当视频参考，机位按本镜重设",
    cut: "上一镜只作人物 / 服装 / 光源身份参考，构图重设",
    hard: "禁止沿用上一镜画面，改用素材参考图重新锚定",
    unknown: "未标注接点：先按连续处理，请补标接点类型",
  };

  /** 接点说明行：提示词包给的整句已经带类型前缀，别重复拼一遍 */
  function jointLine(unit, joint) {
    const ref = String((unit && unit.jointReference) || "").trim();
    const tail = ref
      ? ref.replace(/^(?:硬切|切换|连续|未标注)(?:接点)?\s*[·・:：,，-]?\s*/, "")
      : String((unit && unit.continuity) || "").trim();
    return `${JOINT_LABEL[joint]} · ${tail || JOINT_HINT[joint]}`;
  }

  function unitJoint(unit) {
    const kind = String((unit && unit.joint) || "").toLowerCase();
    return Object.prototype.hasOwnProperty.call(JOINT_LABEL, kind) ? kind : "unknown";
  }

  /** 输出目录里的视频用 annotated 路径交给 VHS_LoadVideo */
  function annotatedVideoName(shot) {
    const path = shot.subfolder ? `${shot.subfolder}/${shot.filename}` : shot.filename;
    return shot.type && shot.type !== "input" ? `[${shot.type}]${path}` : path;
  }

  /** 上一镜视频是否真的能从 /view 读到：读不到就别接，免得整镜排队失败 */
  async function videoReachable(shot) {
    if (!shot || !shot.filename) return false;
    try {
      const query = new URLSearchParams({
        filename: shot.filename,
        subfolder: shot.subfolder || "",
        type: shot.type || "output",
      });
      const route = `/view?${query.toString()}`;
      // 必须走 api.fetchApi：裸 fetch 不带登录凭据，pod 网关会回「需要授权」
      const response =
        typeof api.fetchApi === "function"
          ? await api.fetchApi(route, { method: "HEAD", cache: "no-store" })
          : await fetch(typeof api.apiURL === "function" ? api.apiURL(route) : route, {
              method: "HEAD",
              cache: "no-store",
            });
      return response.ok;
    } catch (error) {
      return false;
    }
  }

  /**
   * 用面板的 API 通道把视频取成 blob 地址：播放和下载都走这里。
   * 直接把 /view 地址塞进 <video src> 或新标签，浏览器不会带登录凭据，
   * pod 网关会回「需要授权」；api.fetchApi 才带。
   */
  async function shotVideoBlobUrl(shot) {
    if (!shot || !shot.filename) return "";
    const query = new URLSearchParams({
      filename: shot.filename,
      subfolder: shot.subfolder || "",
      type: shot.type || "output",
    });
    try {
      const response = await api.fetchApi(`/view?${query.toString()}`, { cache: "no-store" });
      if (!response.ok) return "";
      return URL.createObjectURL(await response.blob());
    } catch (error) {
      return "";
    }
  }

  /** 触发浏览器把 blob 存成本地文件 */
  function triggerDownload(url, filename) {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  /** 批量下载进行中：防止重复点 */
  let batchRunning = false;

  /**
   * 批量下载：清单里所有已生成的成片打成一个 zip。
   * 后端先起任务再返回任务号，前端轮询「已打包 N/M」，打包好再单独下载 zip；
   * 200+ 个视频一次请求等完会被网关超时掐断，也会让界面看起来像卡死。
   */
  async function downloadAllVideos() {
    const units = state.doc ? state.doc.units : [];
    const items = units
      .map((unit) => {
        const shot = state.videos[unit.id];
        if (!shot || !shot.filename) return null;
        return {
          label: unit.id,
          filename: shot.filename,
          subfolder: shot.subfolder || "",
          type: shot.type || "output",
        };
      })
      .filter(Boolean);
    if (!items.length) {
      toast("清单里还没有已生成的成片", "err");
      return;
    }
    if (batchRunning) {
      toast("正在打包，等当前任务结束再点", "warn");
      return;
    }
    batchRunning = true;
    try {
      toast(`正在打包 ${items.length} 个视频…`, "ok");
      const start = await api.fetchApi("/storyboard/batch-download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      const info = await start.json().catch(() => null);
      if (!start.ok || !info || !info.job) {
        throw new Error((info && info.message) || `HTTP ${start.status}`);
      }
      const job = info.job;
      const total = Number(info.total) || items.length;
      const deadline = Date.now() + 2 * 60 * 60 * 1000;
      let final = null;
      while (Date.now() < deadline) {
        await sleep(1000);
        const response = await api.fetchApi(
          `/storyboard/batch-download/status?job=${encodeURIComponent(job)}`,
          { cache: "no-store" }
        );
        const status = await response.json().catch(() => null);
        if (!response.ok || !status) {
          throw new Error((status && status.message) || `HTTP ${response.status}`);
        }
        if (status.state === "error") throw new Error(status.error || "打包失败");
        if (status.state === "empty") throw new Error("这些视频都不在服务器上了");
        if (status.state === "done") {
          final = status;
          break;
        }
        toast(`正在打包 ${Number(status.done) || 0}/${total} 个视频…`, "ok");
      }
      if (!final) throw new Error("打包超过 2 小时，建议分批下载");
      const size = Number(final.size) || 0;
      const sizeText = size ? `，${(size / 1073741824).toFixed(2)} GB` : "";
      toast(`打包完成：${final.added} 个${final.missing ? `，跳过 ${final.missing} 个` : ""}${sizeText}，开始下载…`, "ok");
      if (size > 2 * 1073741824) {
        logLine(`打包 ${sizeText}：浏览器要先把整个 zip 缓存在内存里，太大可能卡住；建议分批下载`, "warn");
      }
      const file = await api.fetchApi(`/storyboard/batch-download/file?job=${encodeURIComponent(job)}`, {
        cache: "no-store",
      });
      if (!file.ok) {
        const data = await file.json().catch(() => null);
        throw new Error((data && data.message) || `下载失败：HTTP ${file.status}`);
      }
      toast(`正在下载 zip${sizeText}…`, "ok");
      const url = URL.createObjectURL(await file.blob());
      triggerDownload(url, `分镜成片_${final.added}条.zip`);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast(
        `已下载 ${final.added} 个视频${final.missing ? `；${final.missing} 个不在服务器上，已跳过` : ""}`,
        "ok"
      );
    } catch (error) {
      toast(`打包失败：${error && error.message ? error.message : error}`, "err");
    } finally {
      batchRunning = false;
    }
  }

  let playerWrap = null;
  let playerBlobUrl = "";
  function closePlayer() {
    if (playerWrap && playerWrap.parentNode) playerWrap.parentNode.removeChild(playerWrap);
    playerWrap = null;
    if (playerBlobUrl) {
      URL.revokeObjectURL(playerBlobUrl);
      playerBlobUrl = "";
    }
  }

  /** 面板内看这一镜的视频，看完直接标合格 / 不合格 */
  async function openShotPlayer(unitId) {
    const shot = state.videos[unitId];
    if (!shot || !shot.filename) {
      toast("这一镜还没有生成视频", "err");
      return;
    }
    closePlayer();
    const wrap = document.createElement("div");
    wrap.className = "sb-modal";
    wrap.innerHTML = `
      <div class="sb-modal-box">
        <div class="sb-modal-head">
          <b>${escapeHtml(unitId)}</b>
          <span class="sb-hint">${escapeHtml(shot.filename)}</span>
          <button class="sb-btn dim" data-player="close">×</button>
        </div>
        <div class="sb-player"><video controls autoplay playsinline data-player="video"></video></div>
        <div class="sb-modal-foot">
          <span class="sb-hint grow" data-player="hint">正在读取视频…</span>
          <button class="sb-btn" data-player="download">下载</button>
          <button class="sb-btn ok" data-player="pass">合格</button>
          <button class="sb-btn bad" data-player="fail">不合格</button>
        </div>
      </div>`;
    wrap.addEventListener("click", async (event) => {
      if (event.target === wrap) {
        closePlayer();
        return;
      }
      const button = event.target.closest("[data-player]");
      if (!button) return;
      const action = button.dataset.player;
      if (action === "close") {
        closePlayer();
        return;
      }
      if (action === "download") {
        const filename = shot.filename || `${unitId}.mp4`;
        const url = playerBlobUrl || (await shotVideoBlobUrl(shot));
        if (!url) {
          toast("下载失败：视频读不到，登录可能已过期，刷新页面重新登录后再试", "err");
          return;
        }
        triggerDownload(url, filename);
        if (url !== playerBlobUrl) setTimeout(() => URL.revokeObjectURL(url), 60000);
        return;
      }
      setVerdict(unitId, action === "pass" ? "pass" : "fail");
      closePlayer();
    });
    root.appendChild(wrap);
    playerWrap = wrap;

    const video = wrap.querySelector('[data-player="video"]');
    const hint = wrap.querySelector('[data-player="hint"]');
    const url = await shotVideoBlobUrl(shot);
    if (playerWrap !== wrap) {
      if (url) URL.revokeObjectURL(url);
      return;
    }
    if (!url) {
      if (hint) hint.textContent = "视频读不到：登录可能已过期，刷新页面重新登录后再试";
      toast("视频读不到：登录可能已过期", "err");
      return;
    }
    playerBlobUrl = url;
    video.src = url;
    if (hint) hint.textContent = "有问题就标不合格，提醒自己这一镜要重做（标记不影响自动模式）";
  }

  /** 记下这一镜的验收结论；只作人工标记，不参与自动调度 */
  function setVerdict(unitId, value) {
    if (value === "pass" || value === "fail") state.verdict[unitId] = value;
    else delete state.verdict[unitId];
    // 标不合格 = 这一镜要重做：取消「已做」，自动模式才会重新应用并排队
    if (value === "fail") delete state.applied[unitId];
    persist();
    renderList();
    renderProgress();
    renderOverview();
    const label = value === "pass" ? "合格" : value === "fail" ? "不合格" : "待检";
    toast(`${unitId} 已标为${label}`, value === "fail" ? "warn" : "ok");
  }

  /**
   * 让后端把上一镜视频转存到 input/storyboard_ref，返回 VHS 可用的普通路径。
   * 返回 null = 后端不支持这个接口（退回 [output] 方案）；"" = 文件确实不可用。
   */
  async function stageVideoForLoad(shot) {
    if (!shot || !shot.filename) return "";
    try {
      const response = await api.fetchApi("/storyboard/ref-video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: shot.filename,
          subfolder: shot.subfolder || "",
          type: shot.type || "output",
        }),
      });
      if (response.status === 404) return null;
      const data = await response.json().catch(() => null);
      return data && data.ok && data.name ? data.name : "";
    } catch (error) {
      return null;
    }
  }

  /**
   * 跨镜衔接：把上一镜生成出来的视频接到 ref_videos.ref_video_0（提示词里的 <Video 1>）。
   * 只有同一场才接；视频读不到就跳过，绝不让整批自动模式停在一镜上。
   */
  async function applyUnitVideo(unit) {
    lastVideoBound = null;
    if (!referenceVideoSlots(app).length) return { ok: true, message: "" };
    // 硬切：不沿用上一镜任何画面，直接断开参考视频
    if (unitJoint(unit) === "hard") {
      const cleared = clearVideoSlotsFrom(app, 0);
      return { ok: true, message: cleared ? "硬切：已断开上一镜参考视频" : "硬切：不接上一镜" };
    }
    // 分段投喂契约：只有标「尾帧续接」的段接上一段尾帧，其余段首帧图锚定、不沿用上一段画面
    if (state.doc && state.doc.segmentContract && !unit.continuityFromPrev) {
      const cleared = clearVideoSlotsFrom(app, 0);
      return { ok: true, message: cleared ? "首帧图锚定：已断开上一段参考视频" : "首帧图锚定：不接上一段" };
    }
    if (settings().continuityVideo === false) {
      const cleared = clearVideoSlotsFrom(app, 0);
      return { ok: true, message: cleared ? "已关闭跨镜接续，清空参考视频" : "" };
    }
    const prev = previousUnit(unit);
    const shot = prev ? state.shots[prev.id] : null;
    if (!prev) {
      const cleared = clearVideoSlotsFrom(app, 0);
      return { ok: true, message: cleared ? `已断开上一镜的参考视频（${cleared} 路）` : "" };
    }
    if (!shot || !shot.filename) {
      const cleared = clearVideoSlotsFrom(app, 0);
      return {
        ok: true,
        message: `${unit.id} 标了尾帧续接，但 ${prev.id} 还没有成片——先跑 ${prev.id}，否则这一段接不上${
          cleared ? `（已清空上一镜残留 ${cleared} 路参考视频）` : ""
        }`,
      };
    }
    // 上一段成片是按当时的帧数生成的：段头后来改过长度，续接会跳帧、尾帧也对不上
    const prevFrames = Number(shot.frames) || 0;
    const nowFrames = Number(prev.frames) || 0;
    const framesNote =
      prevFrames && nowFrames && prevFrames !== nowFrames
        ? `；注意：${prev.id} 成片是 ${prevFrames} 帧，现在段头是 ${nowFrames} 帧，建议先重跑 ${prev.id}`
        : "";
    // 先让后端转存到 input；文件不在了就跳过接续，别让 VHS 校验把整批停下
    const staged = await stageVideoForLoad(shot);
    if (staged === "") {
      delete state.shots[prev.id];
      persist();
      const cleared = clearVideoSlotsFrom(app, 0);
      return {
        ok: true,
        message: `上一镜视频 ${shot.filename} 不在服务器上，已跳过接续${cleared ? "并清空视频位" : ""}`,
      };
    }
    if (!staged && !(await videoReachable(shot))) {
      const cleared = clearVideoSlotsFrom(app, 0);
      return {
        ok: true,
        message: `上一镜视频读不到（${shot.filename}），已跳过接续${cleared ? "并清空视频位" : ""}`,
      };
    }
    // 续接只取上一段最后 3—5 秒：总帧优先用实拍记录的 frames，其次段头对齐帧数，最后按时长×24 估
    const totalFrames =
      Number(shot.frames) ||
      Number(prev.frames) ||
      Math.round((Number(prev.duration) || 0) * 24) ||
      0;
    const result = ensureReferenceVideo(app, 0, staged || annotatedVideoName(shot), {
      tailFrames: 120,
      totalFrames,
    });
    if (!result.ok) return { ok: true, message: `参考视频没接上：${result.message}` };
    lastVideoBound = { unitId: prev.id, filename: shot.filename };
    const tailSec = totalFrames > 0 ? Math.min(5, totalFrames / 24).toFixed(1).replace(/\.0$/, "") : "";
    const tailNote = tailSec ? `（取末 ${tailSec} 秒）` : "";
    return { ok: true, message: `参考视频 ← ${prev.id}${tailNote}${framesNote}` };
  }

  /** 本镜是否武打：用户手动覆盖优先；自动判断只在「武打自动」勾上时生效 */
  function unitFight(unit) {
    if (typeof state.fight[unit.id] === "boolean") {
      return { on: state.fight[unit.id], manual: true };
    }
    if (settings().fightAuto === false) return { on: false, manual: false, autoOff: true };
    return { on: looksLikeFight(unit), manual: false };
  }

  /** 按本镜类型开关武打 LoRA 与速度滑块（工作流没有这些 LoRA 时静默跳过） */
  function applyUnitFight(unit) {
    if (settings().fightAuto === false && typeof state.fight[unit.id] !== "boolean") {
      return { ok: true, message: "" };
    }
    const fight = unitFight(unit);
    const result = setFightLoras(app, fight.on, fightSpeedFor(unit));
    if (!result.ok) return { ok: true, message: "" };
    if (!fight.on) return { ok: true, message: "武打 LoRA 已旁路" };
    const speed = result.speed != null ? `，速度 ${result.speed}` : "";
    return { ok: true, message: `武打 LoRA 开启（${result.loras.join(" / ")}${speed}）` };
  }

  // ---------- 取上一镜末帧：可拖框裁出局部（跨景别时当局部参考） ----------

  let sampler = null; // { unit, prev, image, rect, wrap }

  function closeSampler() {
    if (sampler && sampler.wrap && sampler.wrap.parentNode) sampler.wrap.parentNode.removeChild(sampler.wrap);
    sampler = null;
  }

  function openSampler(unit) {
    const prev = previousUnit(unit);
    const shot = prev ? state.shots[prev.id] : null;
    if (!prev || !shot || !shot.filename) {
      toast("上一镜还没有可用的输出视频", "err");
      return;
    }
    closeSampler();
    const query = new URLSearchParams({
      filename: shot.filename,
      subfolder: shot.subfolder || "",
      type: shot.type || "output",
    });
    const url = typeof api.apiURL === "function" ? api.apiURL(`/view?${query.toString()}`) : `/view?${query}`;
    const wrap = document.createElement("div");
    wrap.className = "sb-modal";
    wrap.innerHTML = `
      <div class="sb-modal-box">
        <div class="sb-modal-head">
          <b>取上一镜末帧</b>
          <span class="sb-hint">${escapeHtml(prev.id)} · ${escapeHtml(shot.filename)}</span>
          <button class="sb-btn dim" data-sampler="close">×</button>
        </div>
        <div class="sb-modal-canvas"><canvas data-el="sampler-canvas"></canvas></div>
        <div class="sb-modal-foot">
          <span class="sb-hint grow" data-el="sampler-info">正在读取视频…</span>
          <button class="sb-btn" data-sampler="reset">整帧</button>
          <button class="sb-btn primary" data-sampler="ok">插入本镜参考</button>
        </div>
      </div>`;
    root.appendChild(wrap);
    sampler = { unit, prev, image: null, rect: null, wrap };
    const canvas = wrap.querySelector('[data-el="sampler-canvas"]');
    const info = wrap.querySelector('[data-el="sampler-info"]');
    canvas.width = 640;
    canvas.height = 360;
    bindSamplerEvents(wrap, canvas, info);
    loadSamplerFrame(url, canvas, info);
  }

  /** 用隐藏的 <video> 抽最后一帧画进 canvas（不需要 ffmpeg） */
  function loadSamplerFrame(url, canvas, info) {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = url;
    const fail = () => {
      if (info) info.textContent = "浏览器读不了这个视频：可以在剪辑软件里截一帧拖进素材库";
    };
    video.addEventListener("error", fail, { once: true });
    video.addEventListener(
      "loadedmetadata",
      () => {
        try {
          video.currentTime = Math.max(0, (video.duration || 1) - 0.08);
        } catch (error) {
          fail();
        }
      },
      { once: true }
    );
    video.addEventListener(
      "seeked",
      () => {
        if (!sampler) return;
        const max = 1280;
        const scale = Math.min(1, max / Math.max(1, video.videoWidth || max));
        const image = document.createElement("canvas");
        image.width = Math.max(2, Math.round((video.videoWidth || 640) * scale));
        image.height = Math.max(2, Math.round((video.videoHeight || 360) * scale));
        image.getContext("2d").drawImage(video, 0, 0, image.width, image.height);
        sampler.image = image;
        drawSampler(canvas, info);
      },
      { once: true }
    );
  }

  /** 画底图 + 选区；选区存的是原图像素坐标 */
  function drawSampler(canvas, info) {
    const st = sampler;
    if (!st || !st.image) return;
    const box = canvas.parentElement ? canvas.parentElement.clientWidth : 640;
    const width = Math.max(240, Math.min(760, box - 2));
    const scale = width / st.image.width;
    canvas.width = Math.max(2, Math.round(st.image.width * scale));
    canvas.height = Math.max(2, Math.round(st.image.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(st.image, 0, 0, canvas.width, canvas.height);
    if (st.rect) {
      const k = canvas.width / st.image.width;
      const x = st.rect.x * k;
      const y = st.rect.y * k;
      const w = st.rect.w * k;
      const h = st.rect.h * k;
      ctx.fillStyle = "rgba(0,0,0,.45)";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.clearRect(x, y, w, h);
      ctx.drawImage(st.image, st.rect.x, st.rect.y, st.rect.w, st.rect.h, x, y, w, h);
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);
    }
    updateSamplerInfo(info);
  }

  function updateSamplerInfo(info) {
    if (!info || !sampler || !sampler.image) return;
    const rect = sampler.rect;
    info.textContent = rect
      ? `选区 ${Math.round(rect.w)}×${Math.round(rect.h)} 像素，拖框可重选`
      : `整帧 ${sampler.image.width}×${sampler.image.height}，在画面上拖框可裁出局部`;
  }

  function bindSamplerEvents(wrap, canvas, info) {
    let start = null;
    const toCanvas = (event) => {
      const rect = canvas.getBoundingClientRect();
      const width = canvas.width || 1;
      const height = canvas.height || 1;
      return {
        x: Math.max(0, Math.min(width, ((event.clientX - rect.left) / Math.max(1, rect.width)) * width)),
        y: Math.max(0, Math.min(height, ((event.clientY - rect.top) / Math.max(1, rect.height)) * height)),
      };
    };
    canvas.addEventListener("pointerdown", (event) => {
      if (!sampler || !sampler.image) return;
      event.preventDefault();
      start = toCanvas(event);
      sampler.rect = null;
      drawSampler(canvas, info);
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!start || !sampler || !sampler.image) return;
      const at = toCanvas(event);
      const k = sampler.image.width / (canvas.width || 1);
      const x = Math.min(start.x, at.x) * k;
      const y = Math.min(start.y, at.y) * k;
      const w = Math.abs(at.x - start.x) * k;
      const h = Math.abs(at.y - start.y) * k;
      sampler.rect = w > 4 && h > 4 ? { x, y, w, h } : null;
      drawSampler(canvas, info);
    });
    const end = () => {
      start = null;
    };
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);
    wrap.addEventListener("click", (event) => {
      const action = event.target.closest("[data-sampler]");
      if (!action) return;
      const cmd = action.dataset.sampler;
      if (cmd === "close") closeSampler();
      else if (cmd === "reset") {
        if (sampler) sampler.rect = null;
        drawSampler(canvas, info);
      } else if (cmd === "ok") commitSampler();
    });
  }

  /** 裁图上传后进素材库，并绑定到本镜最后一个参考位 */
  async function commitSampler() {
    const st = sampler;
    if (!st || !st.image) {
      toast("视频还没读出来，等一秒再点", "err");
      return;
    }
    const image = st.image;
    const rect = st.rect;
    const sx = rect ? Math.max(0, Math.round(rect.x)) : 0;
    const sy = rect ? Math.max(0, Math.round(rect.y)) : 0;
    const sw = rect ? Math.min(image.width - sx, Math.round(rect.w)) : image.width;
    const sh = rect ? Math.min(image.height - sy, Math.round(rect.h)) : image.height;
    if (sw < 24 || sh < 24) {
      toast("选区太小了，重新框一下", "err");
      return;
    }
    const cropped = sw < image.width - 2 || sh < image.height - 2;
    const out = document.createElement("canvas");
    out.width = sw;
    out.height = sh;
    out.getContext("2d").drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
    const blob = await new Promise((resolve) => out.toBlob(resolve, "image/png"));
    if (!blob) {
      toast("截图失败", "err");
      return;
    }
    // 不能用 _last_v01 命名：那会被当成上一镜自己的尾帧
    const name = `${st.prev.id}_contin${cropped ? "_crop" : ""}_v01.png`;
    const file = new File([blob], name, { type: "image/png" });
    const form = new FormData();
    form.append("image", file, name);
    form.append("overwrite", "true");
    let uploaded = "";
    try {
      const response = await api.fetchApi("/upload/image", { method: "POST", body: form });
      if (response.ok) {
        const data = await response.json();
        uploaded = data && data.name ? (data.subfolder ? `${data.subfolder}/${data.name}` : data.name) : "";
      }
    } catch (error) {
      uploaded = "";
    }
    if (!uploaded) {
      toast("上传失败：确认 ComfyUI 正在运行", "err");
      return;
    }
    const entry = {
      name,
      path: `session:${name}`,
      image: true,
      audio: false,
      frame: true,
      codes: [st.prev.id],
      units: [st.prev.id],
      uploadedName: uploaded,
      note: `上一镜 ${st.prev.id} 末帧${cropped ? "局部" : ""}`,
    };
    libraryStore.files = [entry, ...libraryStore.files.filter((item) => item.name !== name)];
    saveLibraryStore();
    state.continuity[st.unit.id] = { name, uploadedName: uploaded, cropped, from: st.prev.id };
    persist();
    closeSampler();
    renderList();
    toast(`${name} 已入库，应用这一镜时会接在参考图最后一位`, "ok");
  }

  /** 按工作流的素材入口选择：先写首尾帧，再按 Ref2V 参考位或首帧处理素材 */
  async function applyVisualToUnit(unit) {
    const video = await applyUnitVideo(unit);
    const frames = await applyUnitFrames(unit);
    const audio = await applyUnitAudio(unit);
    const slots = referenceImageSlots(app);
    const refs = slots.length
      ? await applyReferenceImagesToUnit(unit, slots)
      : await applyImageToUnit(unit);
    const message = [video.message, frames.message, refs.message, audio.message].filter(Boolean).join("；");
    return { ok: video.ok && frames.ok && refs.ok && audio.ok, message };
  }

  async function applyImageToUnit(unit) {
    // 工作流有独立首帧入口时，素材不再兼作首帧（首帧只认 S02-U05_first 这类命名）
    if (findFrameInput(app, "first")) return { ok: true, message: "" };
    const explicit = state.images[unit.id];
    const matches = libraryMatches(unit).filter((item) => item.image);

    // 本镜没有素材
    if (!explicit && !matches.length) {
      // H3 计划里首帧是整条链的锚点，不随单个分镜清空；普通工作流才清掉上一镜残留
      if (planInfoSafe()) return { ok: true, message: "" };
      const entry = findImageEntry(app);
      if (entry && entry.kind === "loader" && lastAppliedImage && String(entry.node.id) === lastAppliedImage.nodeId) {
        const widget = (entry.node.widgets || []).find((item) => item && item.name === "image");
        if (widget && String(widget.value) === lastAppliedImage.value) {
          const cleared = lastAppliedImage.value;
          setNodeImage(app, entry.node, "");
          lastAppliedImage = null;
          loadImageFiles();
          return { ok: true, message: `已清空上一镜首帧 ${cleared}（本镜没有素材）` };
        }
      }
      lastAppliedImage = null;
      return { ok: true, message: "" };
    }

    // 先把本镜素材上传到 ComfyUI 的 input 目录（入口有没有都不影响上传）
    const uploaded = [];
    for (const item of matches) {
      const name = await uploadAsset(item);
      if (name) uploaded.push({ entry: item, name });
    }
    if (matches.length && !uploaded.length) {
      return { ok: false, message: "素材上传失败：请确认 ComfyUI 正在运行" };
    }

    const preferred =
      (explicit ? { name: explicit } : null) ||
      uploaded.find((item) => item.entry.units.includes(unit.id)) ||
      uploaded.find((item) => item.entry.codes.some((code) => /^S-/.test(canonicalCode(code)))) ||
      uploaded[0];
    if (!preferred) return { ok: true, message: "" };

    // 自动找入口：已有加载图像节点，或图生视频节点的首帧输入（没接线就自动新建加载图像并接上）
    const entry = findImageEntry(app);
    const target = ensureImageEntry(app, entry);
    const count = uploaded.length ? `素材已上传 ${uploaded.length} 张，` : "";
    if (target && setNodeImage(app, target, preferred.name)) {
      lastAppliedImage = { nodeId: String(target.id), value: String(preferred.name) };
      loadImageFiles();
      return { ok: true, message: `${count}首帧 ${preferred.name} → ${describeImageEntry({ kind: "loader", node: target })}` };
    }
    return {
      ok: true,
      message: `${count}首帧 ${preferred.name} 已上传，但该工作流没有可写入的图像入口（纯文生视频），已跳过`,
    };
  }

  /** 从四边泛洪去掉白色背景，再以所选底色合成（LoadImage 只取 RGB，透明会被丢掉） */
  function cutoutFile(file, bgColor) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        try {
          const width = img.naturalWidth;
          const height = img.naturalHeight;
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(img, 0, 0);
          const imageData = ctx.getImageData(0, 0, width, height);
          const data = imageData.data;
          const total = width * height;
          const removed = new Uint8Array(total);
          const stack = [];
          const push = (x, y) => {
            const index = y * width + x;
            if (removed[index]) return;
            const p = index * 4;
            const r = data[p];
            const g = data[p + 1];
            const b = data[p + 2];
            if (Math.min(r, g, b) < 228) return;
            if (Math.max(r, g, b) - Math.min(r, g, b) > 26) return;
            removed[index] = 1;
            stack.push(index);
          };
          for (let x = 0; x < width; x += 1) {
            push(x, 0);
            push(x, height - 1);
          }
          for (let y = 0; y < height; y += 1) {
            push(0, y);
            push(width - 1, y);
          }
          while (stack.length) {
            const index = stack.pop();
            const x = index % width;
            const y = (index - x) / width;
            if (x > 0) push(x - 1, y);
            if (x + 1 < width) push(x + 1, y);
            if (y > 0) push(x, y - 1);
            if (y + 1 < height) push(x, y + 1);
          }
          const rgb = [
            parseInt(bgColor.slice(1, 3), 16),
            parseInt(bgColor.slice(3, 5), 16),
            parseInt(bgColor.slice(5, 7), 16),
          ];
          // 边缘 1px 混色，减少白边
          for (let index = 0; index < total; index += 1) {
            if (removed[index]) continue;
            const x = index % width;
            const edge =
              (x > 0 && removed[index - 1]) ||
              (x + 1 < width && removed[index + 1]) ||
              (index >= width && removed[index - width]) ||
              (index + width < total && removed[index + width]);
            if (!edge) continue;
            const p = index * 4;
            data[p] = Math.round(data[p] * 0.5 + rgb[0] * 0.5);
            data[p + 1] = Math.round(data[p + 1] * 0.5 + rgb[1] * 0.5);
            data[p + 2] = Math.round(data[p + 2] * 0.5 + rgb[2] * 0.5);
          }
          for (let index = 0; index < total; index += 1) {
            if (!removed[index]) continue;
            const p = index * 4;
            data[p] = rgb[0];
            data[p + 1] = rgb[1];
            data[p + 2] = rgb[2];
            data[p + 3] = 255;
          }
          ctx.putImageData(imageData, 0, 0);
          canvas.toBlob((blob) => resolve(blob), "image/png");
        } catch (error) {
          resolve(null);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    });
  }

  function resetUploads() {
    libraryFiles().forEach((entry) => {
      entry.uploadedName = "";
    });
    librarySync = null;
    saveLibraryStore();
    persist();
  }

  /** ComfyUI input 目录里是否已经有这个文件（重选素材库后 uploadedName 被清空，但文件其实还在服务器上） */
  async function inputFileExists(name, size = null) {
    if (!name) return false;
    const parts = splitInputName(name);
    const query = new URLSearchParams({ filename: parts.filename, type: "input", subfolder: parts.subfolder });
    const route = `/view?${query.toString()}`;
    try {
      // 必须走 api.fetchApi：裸 fetch 不带登录凭据，pod 网关会回「需要授权」
      const response =
        typeof api.fetchApi === "function"
          ? await api.fetchApi(route, { method: "HEAD", cache: "no-store" })
          : await fetch(typeof api.apiURL === "function" ? api.apiURL(route) : route, {
              method: "HEAD",
              cache: "no-store",
            });
      if (!response.ok) return false;
      // 服务器给了大小就顺便比一下：同名但内容换过（大小不同）就重新上传
      const remote = Number(response.headers.get("Content-Length"));
      if (size && Number.isFinite(remote) && remote > 0 && remote !== Number(size)) return false;
      return true;
    } catch (error) {
      return false;
    }
  }

  /** 服务器 input 里某个文件的 SHA-1（14 清单给了 sha1 时用来核对是不是同一张图）；拿不到返回空串 */
  async function serverFileSha1(name) {
    if (!name) return "";
    if (sha1Cache.has(name)) return sha1Cache.get(name);
    if (!(typeof crypto !== "undefined" && crypto.subtle && typeof crypto.subtle.digest === "function")) return "";
    try {
      const parts = splitInputName(name);
      const query = new URLSearchParams({ filename: parts.filename, type: "input", subfolder: parts.subfolder });
      const route = `/view?${query.toString()}`;
      const response =
        typeof api.fetchApi === "function"
          ? await api.fetchApi(route, { cache: "no-store" })
          : await fetch(typeof api.apiURL === "function" ? api.apiURL(route) : route, { cache: "no-store" });
      if (!response.ok) return "";
      const buffer = await response.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-1", buffer);
      const hex = Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      sha1Cache.set(name, hex);
      return hex;
    } catch (error) {
      return "";
    }
  }

  /** localStorage 里存的 uploadedName 可能来自上一个容器 / 上一次会话：复用前先确认文件还在 */
  async function reusableInputName(name, size = null) {
    if (!name) return false;
    if (verifiedInput.has(name)) return true;
    // 抠图后的文件名和原图大小不一样，别拿原图大小去比
    const compare = /_cut\.png$/i.test(name) ? null : size;
    if (!(await inputFileExists(name, compare))) return false;
    verifiedInput.add(name);
    return true;
  }

  async function uploadAsset(entry, persistNow = true) {
    if (!entry.image && !entry.audio) return null;
    let file = fileHandles.get(entry.path);
    // 直接信 uploadedName 会把已经不存在的文件名写进加载节点，排队时报 Invalid image file
    if (entry.uploadedName && (await reusableInputName(entry.uploadedName, file ? file.size : null))) {
      return entry.uploadedName;
    }
    entry.uploadedName = "";
    // 没勾抠图时，服务器 input 里已有同名同大小的文件就直接复用；
    // 这样重选素材库不会把整批文件再白传一遍
    if (!(entry.image && settings().cutout) && (await reusableInputName(entry.name, file ? file.size : null))) {
      entry.uploadedName = entry.name;
      entry.uploadError = "";
      if (persistNow) {
        saveLibraryStore();
        persist();
      }
      return entry.name;
    }
    if (!file) {
      entry.uploadError = "本次会话没有这个文件（刷新/切页后要重新点「素材库」选文件夹）";
      return null;
    }
    let uploadName = entry.name;
    if (entry.image && settings().cutout) {
      try {
        const blob = await cutoutFile(file, settings().cutoutBg || "#000000");
        if (blob) {
          uploadName = `${entry.name.replace(/\.[^.]+$/, "")}_cut.png`;
          file = new File([blob], uploadName, { type: "image/png" });
        }
      } catch (error) {
        /* 抠图失败就用原图 */
      }
    }
    try {
      const form = new FormData();
      form.append("image", file, uploadName);
      form.append("overwrite", "true");
      const response = await api.fetchApi("/upload/image", { method: "POST", body: form });
      if (!response.ok) {
        entry.uploadError = `服务器返回 ${response.status}${response.statusText ? " " + response.statusText : ""}`;
        return null;
      }
      const data = await response.json();
      const name = data && data.name ? (data.subfolder ? `${data.subfolder}/${data.name}` : data.name) : "";
      if (!name) {
        entry.uploadError = "服务器没返回文件名";
        return null;
      }
      entry.uploadedName = name;
      entry.uploadError = "";
      verifiedInput.add(name);
      sha1Cache.delete(name);
      if (persistNow) {
        saveLibraryStore();
        persist();
      }
      return name;
    } catch (error) {
      entry.uploadError = error && error.message ? error.message : "上传异常（网络或 ComfyUI 未响应）";
      return null;
    }
  }

  function librarySyncStage(job) {
    if (!job || !job.running) return "";
    if (job.phase === "push") return ` · 交给本地素材服务 ${job.phaseDone || 0}/${job.phaseTotal || 0}`;
    if (job.phase === "pull") return ` · 服务器直拉 ${job.phaseDone || 0}/${job.phaseTotal || 0}`;
    return "";
  }

  function libraryStatusText() {
    const entries = libraryFiles().filter((entry) => entry.image || entry.audio);
    if (librarySync) {
      const { total, done, uploaded, failed, running } = librarySync;
      if (running) {
        return `正在上传素材到 ComfyUI：${done}/${total}${librarySyncStage(librarySync)}${failed ? `，失败 ${failed}` : ""}…`;
      }
      const pulled = librarySync.pulled ? `，服务器直拉 ${librarySync.pulled} 个` : "";
      return `素材上传完成：${uploaded}/${total} 个已进 ComfyUI input${pulled}${failed ? `，${failed} 个失败` : ""}`;
    }
    if (!entries.length) return "";
    const uploaded = entries.filter((entry) => entry.uploadedName).length;
    return uploaded === entries.length
      ? `素材已在 ComfyUI input：${uploaded}/${entries.length} 个`
      : `已上传 ${uploaded}/${entries.length} 个；点「上传素材」补齐`;
  }

  /** 状态文字 + 上传进度条；元素可能被重建，所以每次都从 root 重新取 */
  function setLibraryStatus() {
    const node = root.querySelector('[data-el="library-text"]');
    if (node) node.textContent = libraryStatusText();
    const wrap = root.querySelector('[data-el="upload-progress"]');
    if (!wrap) return;
    const entries = libraryFiles().filter((entry) => entry.image || entry.audio);
    if (!entries.length) {
      wrap.hidden = true;
      return;
    }
    const total = entries.length;
    const uploaded = entries.filter((entry) => entry.uploadedName).length;
    const done = librarySync ? Math.max(librarySync.done, uploaded) : uploaded;
    const percent = total ? Math.round((done / total) * 100) : 0;
    wrap.hidden = false;
    wrap.classList.toggle("running", !!(librarySync && librarySync.running));
    wrap.classList.toggle("done", percent >= 100 && !(librarySync && librarySync.running));
    const text = wrap.querySelector('[data-el="upload-text"]');
    if (text) {
      const failed = librarySync && librarySync.failed ? librarySync.failed : 0;
      const running = librarySync && librarySync.running;
      // 服务器上传慢，成功数可能长时间是 0，所以把已处理数一起显示，让用户看到进度在动
      text.textContent = `已上传 ${uploaded} / ${total} 个${running ? ` · 处理中 ${done}/${total}${librarySyncStage(librarySync)}` : ""}${failed ? ` · 失败 ${failed}` : ""}`;
    }
    const fill = wrap.querySelector('[data-el="upload-fill"]');
    if (fill) fill.style.width = `${percent}%`;
  }

  // ---------- 本地素材服务（tools/local_share）：点「上传素材」让服务器直接从本机拉 ----------

  function localShareBase() {
    const value = String(settings().localShareUrl || "").trim() || DEFAULT_LOCAL_SHARE_URL;
    return value.replace(/\/+$/, "");
  }

  function setLocalShareStatus(info, note = "") {
    const node = root.querySelector('[data-el="local-share-text"]');
    if (!node) return;
    if (info) {
      const parts = [];
      const manual = String(settings().localSharePublic || "").trim().replace(/\/+$/, "");
      if (manual) parts.push(`外网 ${manual}`);
      if (info.public) parts.push(`外网 ${info.public}`);
      if (Array.isArray(info.lan) && info.lan.length) parts.push(`内网 ${info.lan[0]}`);
      node.textContent = `本地素材服务：已连接（${parts.join(" / ") || localShareBase()}）→ 上传时由服务器直接拉取${note ? `；${note}` : ""}`;
      return;
    }
    node.textContent = "本地素材服务：未运行（仍可浏览器直传，较慢）。首次使用点「下载本地服务」解压后双击 启动本地素材服务.bat";
  }

  async function probeLocalShare(force = false) {
    const base = localShareBase();
    const now = Date.now();
    if (!force && localShareCache.base === base && now - localShareCache.at < 5000) {
      return localShareCache.info;
    }
    let info = null;
    try {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 1500) : null;
      const response = await fetch(`${base}/api/health`, {
        method: "GET",
        cache: "no-store",
        signal: controller ? controller.signal : undefined,
      });
      if (timer) clearTimeout(timer);
      if (response.ok) {
        const data = await response.json();
        if (data && data.ok && data.app === LOCAL_SHARE_APP) info = data;
      }
    } catch (error) {
      info = null;
    }
    localShareCache.base = base;
    localShareCache.at = now;
    localShareCache.info = info;
    return info;
  }

  /** ComfyUI 页面是不是就在本机 / 局域网里（是的话服务器拉素材优先走内网地址） */
  function pageIsPrivateHost() {
    const host = String((typeof location !== "undefined" && location.hostname) || "").toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    );
  }

  /** 候选下载地址：手动外网地址 > 公网 > 内网；ComfyUI 页面本身在局域网里时优先内网 */
  function localShareBases(info) {
    const bases = [];
    const push = (value) => {
      const base = String(value || "").trim().replace(/\/+$/, "");
      if (base && !bases.includes(base)) bases.push(base);
    };
    push(settings().localSharePublic);
    const lan = (info && Array.isArray(info.lan) ? info.lan : [])
      .map((item) => String(item || "").trim().replace(/\/+$/, ""))
      .filter(Boolean);
    if (pageIsPrivateHost()) {
      lan.forEach(push);
      push(info && info.public);
    } else {
      push(info && info.public);
      lan.forEach(push);
    }
    return bases;
  }

  /** 把浏览器里的素材交给本地素材服务（127.0.0.1 本地回环），返回 token 等 */
  async function shareFileToLocal(entry, base) {
    const file = fileHandles.get(entry.path);
    if (!file) throw new Error("本次会话没有这个文件");
    const query = new URLSearchParams({ name: entry.name });
    const response = await fetch(`${base}/api/put?${query.toString()}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || !data.ok || !data.token) {
      throw new Error((data && data.message) || `本地素材服务返回 ${response.status}`);
    }
    return data;
  }

  /** 请服务器从本机临时地址拉素材（分批提交，单批 3 个；失败的文件由调用方回退浏览器直传） */
  async function pullAssetsViaServer(items, onProgress) {
    const settled = [];
    const chunk = 3;
    for (let i = 0; i < items.length; i += chunk) {
      const batch = items.slice(i, i + chunk);
      let results = [];
      try {
        const response = await api.fetchApi("/storyboard/assets/pull", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: batch.map((item) => ({ name: item.name, urls: item.urls, size: item.size })),
          }),
        });
        const data = await response.json().catch(() => null);
        if (response.ok && data && Array.isArray(data.results)) results = data.results;
      } catch (error) {
        results = [];
      }
      batch.forEach((item, index) => settled.push({ item, result: results[index] || null }));
      if (onProgress) onProgress(Math.min(items.length, i + chunk));
    }
    return settled;
  }

  async function downloadLocalSharePackage() {
    try {
      const response = await api.fetchApi("/storyboard/local-share/package", { cache: "no-store" });
      if (!response.ok) throw new Error(`服务器返回 ${response.status}`);
      const url = URL.createObjectURL(await response.blob());
      triggerDownload(url, "分镜面板_本地素材服务.zip");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast("已下载本地素材服务：解压后右键「启动本地素材服务.bat」以管理员身份运行", "ok");
    } catch (error) {
      toast(`下载本地素材服务失败：${error && error.message ? error.message : error}`, "err");
    }
  }

  /** 选完素材文件夹就整批传进 ComfyUI 的 input 目录：之后刷新页面也能直接用 */
  async function syncLibraryToComfy() {
    if (librarySync && librarySync.running) {
      toast("素材正在上传中，完成时会有提示", "ok");
      return;
    }
    const entries = libraryFiles().filter((entry) => entry.image || entry.audio);
    if (!entries.length) {
      toast("素材库是空的：先点「素材库」选文件夹", "err");
      return;
    }
    const pending = entries.filter((entry) => !entry.uploadedName);
    const job = {
      total: entries.length,
      done: entries.length - pending.length,
      uploaded: entries.length - pending.length,
      failed: 0,
      reasons: [],
      pulled: 0,
      direct: 0,
      phase: "",
      phaseDone: 0,
      phaseTotal: 0,
      running: true,
      cancelled: false,
    };
    librarySync = job;
    libraryListener();
    if (!pending.length) {
      job.running = false;
      libraryListener();
      renderAssets();
      toast(`素材已经在 ComfyUI input 里（${entries.length} 个），不用重复上传`, "ok");
      return;
    }
    // 刷新 / 切页后文件句柄会丢，先明确告诉用户要重新选文件夹，不要空跑一轮再报失败
    if (pending.every((entry) => !fileHandles.has(entry.path))) {
      job.failed = pending.length;
      job.running = false;
      job.reasons = [{ name: pending[0].name, reason: "本次会话没有这些文件（刷新/切页后要重新点「素材库」选文件夹）" }];
      saveLibraryStore();
      libraryListener();
      renderAssets();
      toast("素材文件不在本次会话：请重新点「素材库」选文件夹后再上传（已传过的不会重传）", "err");
      return;
    }
    try {
      // 路线一：本地素材服务在运行 → 浏览器先把素材交给本机（回环，快），
      // 再让 ComfyUI 服务器从本机地址直接拉进 input（不经云网关，避免慢慢传）
      let directEntries = [];
      const info = await probeLocalShare(true);
      setLocalShareStatus(info);
      if (info) {
        const base = localShareBase();
        const bases = localShareBases(info);
        // 抠图是浏览器里用 canvas 现算的，这类图仍然走浏览器直传
        const shareable = pending.filter(
          (entry) => fileHandles.has(entry.path) && !(entry.image && settings().cutout)
        );
        directEntries = pending.filter((entry) => !shareable.includes(entry));
        const items = [];
        const localErrors = [];
        job.phase = "push";
        job.phaseDone = 0;
        job.phaseTotal = shareable.length;
        libraryListener();
        for (let index = 0; index < shareable.length; index += 1) {
          if (job.cancelled) throw new Error("已停止");
          const entry = shareable[index];
          try {
            const shared = await shareFileToLocal(entry, base);
            const tokenPath = `/dl/${encodeURIComponent(shared.token)}`;
            const handle = fileHandles.get(entry.path);
            const urls = bases.map((item) => `${item}${tokenPath}`);
            // 本地服务可能在这次上传前才完成 UPnP 映射：它返回的地址比探测时的更新，补进候选地址
            const extraUrls = (Array.isArray(shared.urls) ? shared.urls : [])
              .map((url) => String(url || "").trim())
              .filter((url) => url && !urls.includes(url));
            if (pageIsPrivateHost()) urls.push(...extraUrls);
            else urls.unshift(...extraUrls);
            items.push({
              entry,
              name: shared.name || entry.name,
              size: shared.size || (handle ? handle.size : null),
              urls,
            });
          } catch (error) {
            localErrors.push(`${entry.name}（${error.message}）`);
            directEntries.push(entry);
          }
          job.phaseDone = index + 1;
          libraryListener();
        }
        if (items.length) {
          job.phase = "pull";
          job.phaseDone = 0;
          job.phaseTotal = items.length;
          libraryListener();
          const settled = await pullAssetsViaServer(items, (done) => {
            job.phaseDone = done;
            libraryListener();
          });
          for (const { item, result } of settled) {
            if (result && result.ok) {
              const name = result.name || item.name;
              item.entry.uploadedName = name;
              item.entry.uploadError = "";
              verifiedInput.add(name);
              sha1Cache.delete(name);
              job.uploaded += 1;
              job.pulled += 1;
              job.done += 1;
              saveLibraryStore();
              libraryListener();
            } else {
              const reason = (result && result.error) || "服务器拉取失败";
              localErrors.push(`${item.entry.name}（${reason}）`);
              directEntries.push(item.entry);
            }
          }
        }
        if (localErrors.length) {
          logLine(
            `本地素材服务直拉未成功 ${localErrors.length} 个，已转为浏览器直传：${localErrors
              .slice(0, 3)
              .join("；")}${localErrors.length > 3 ? "…" : ""}`,
            "warn"
          );
        }
      } else {
        directEntries = pending.slice();
        if (!localShareHintShown) {
          localShareHintShown = true;
          logLine(
            "未检测到本地素材服务（默认 127.0.0.1:53318）：本次走浏览器直传，较慢。素材库点「下载本地服务」可开启服务器直拉",
            "info"
          );
        }
      }
      job.phase = "";
      job.phaseDone = 0;
      job.phaseTotal = 0;
      // 路线二 / 兜底：浏览器直接 POST 到 ComfyUI（原有路径）
      let cursor = 0;
      const worker = async () => {
        while (cursor < directEntries.length) {
          const entry = directEntries[cursor];
          cursor += 1;
          if (job.cancelled) return;
          if (!fileHandles.has(entry.path)) {
            entry.uploadError = "本次会话没有这个文件（刷新/切页后要重新点「素材库」选文件夹）";
            job.failed += 1;
            job.reasons.push({ name: entry.name, reason: entry.uploadError });
          } else {
            const name = await uploadAsset(entry, false);
            if (name) {
              job.uploaded += 1;
              job.direct += 1;
            } else {
              job.failed += 1;
              job.reasons.push({ name: entry.name, reason: entry.uploadError || "未知原因" });
            }
          }
          job.done += 1;
          // 服务器上传慢时进度条要一点点走，所以每个文件完成都刷新一次
          saveLibraryStore();
          libraryListener();
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    } finally {
      job.phase = "";
      job.running = false;
      saveLibraryStore();
      libraryListener();
      renderAssets();
      const { uploaded, failed, total, pulled, direct } = job;
      if (!job.cancelled) {
        if (failed) {
          const reasons = [...new Set(job.reasons.map((item) => item.reason))];
          const via = pulled ? `（服务器直拉 ${pulled} 个）` : "";
          logLine(
            `上传失败 ${failed} 个：${job.reasons
              .slice(0, 5)
              .map((item) => `${item.name}（${item.reason}）`)
              .join("；")}${failed > 5 ? "…" : ""}`,
            "err"
          );
          toast(`素材已上传 ${uploaded}/${total} 个${via}，${failed} 个失败：${reasons[0]}`, "err");
        } else if (pulled) {
          toast(
            `素材已上传 ${uploaded}/${total} 个到 ComfyUI input（服务器直拉 ${pulled} 个${direct ? `，浏览器直传 ${direct} 个` : ""}）`,
            "ok"
          );
        } else {
          toast(`素材已上传 ${uploaded}/${total} 个到 ComfyUI input`, "ok");
        }
      }
    }
  }

  function visibleUnits() {
    if (!state.doc) return [];
    let units = state.doc.units;
    if (state.filterScene !== "all") {
      units = units.filter((unit) => unit.scene === state.filterScene);
    }
    if (state.hideDone) {
      // 不合格的镜要一直看得见，否则改完提示词就找不到要补哪几镜
      units = units.filter((unit) => !state.applied[unit.id] || state.verdict[unit.id] === "fail");
    }
    const keyword = state.search.trim().toLowerCase();
    if (keyword) {
      units = units.filter((unit) =>
        [unit.id, unit.promptZh, unit.promptEn, unit.audio, unit.assets.join(" ")]
          .join(" ")
          .toLowerCase()
          .includes(keyword)
      );
    }
    return units;
  }

  function paramsLine(unit, expanded) {
    const params = unit.params || cloneTierDefaults().B;
    const duration = unit.durationText || `${Math.round(params.frames / params.fps)} 秒`;
    // H3 的帧数按 24fps 落到 17k+5 网格，这里显示实际会写入的帧数
    const isH3 = !!findH3PlanNode(app);
    const seconds = Number(unit.duration) > 0 ? Number(unit.duration) : params.frames / (params.fps || 16);
    // 交付稿已给出 17k+5 的帧数就直接用，没有才按秒数换算
    const frames = Number(unit.frames) > 0 ? Number(unit.frames) : isH3 ? alignedFrames(seconds) : params.frames;
    const parts = [
      params.name,
      `${duration}（生成 ${frames} 帧${isH3 ? ` = ${(frames / 24).toFixed(1)} 秒 · 24fps` : ""}）`,
      `${params.width}×${params.height}`,
      `${params.steps} 步`,
      `CFG ${params.cfg}`,
      `种子 ${seedLabel(settings())}`,
    ];
    if (expanded) {
      parts.push(`${params.sampler} / ${params.scheduler}`, `shift ${params.shift}`, `降噪 ${params.denoise}`, `候选 ${params.candidates}`);
    }
    return parts.join(" · ");
  }

  function cardHtml(unit) {
    const expanded = !!state.expanded[unit.id];
    const applied = !!state.applied[unit.id];
    const stale = !applied && !!state.stale[unit.id];
    const unverified = !!state.unverified[unit.id];
    const verdict = state.verdict[unit.id] === "pass" || state.verdict[unit.id] === "fail" ? state.verdict[unit.id] : "";
    const shot = state.videos[unit.id];
    const verdictLabel = verdict === "pass" ? "合格" : verdict === "fail" ? "不合格" : "待检";
    const assets = unit.assets.length
      ? `<div class="sb-tags">${unit.assets
          .map((code) => {
            const name = assetName(code);
            return `<span class="sb-tag">${escapeHtml(code)}${name ? " " + escapeHtml(name) : ""}</span>`;
          })
          .join("")}</div>`
      : "";
    // 14 挂图清单已读入时，直接把「Picture N → 素材编号 → 文件名」摊在卡片上
    const pictureList = manifestPictures(unit);
    const pictureLine =
      pictureList && pictureList.length
        ? `<div class="sb-line"><b>挂图</b> ${pictureList
            .map((pic) => {
              const base = `P${pic.index} ${pic.assetId || "-"} ${pic.file || pic.name || ""}`;
              if (pic.kind !== "关键帧") return base;
              const role = pic.role === "first" ? "首帧" : pic.role === "last" ? "尾帧" : "关键帧";
              return `${base}（${role} frame=${pic.frameIdx}）`;
            })
            .map((text) => escapeHtml(text))
            .join(" ｜ ")}</div>`
        : "";
    const image = state.images[unit.id];
    const imageLine = image ? `<div class="sb-line"><b>首帧图</b> ${escapeHtml(image)}</div>` : "";
    const libFiles = libraryMatches(unit);
    const libLine = libFiles.length
      ? `<div class="sb-line"><b>素材库</b> ${escapeHtml(
          libFiles
            .slice(0, 3)
            .map((entry) => entry.name)
            .join("、")
        )}${libFiles.length > 3 ? "…" : ""}</div>`
      : "";
    const firstFrame = pickUnitFrame(unit, "first");
    const lastFrame = pickUnitFrame(unit, "last");
    const prevUnit = previousUnit(unit);
    const prevShot = prevUnit ? state.shots[prevUnit.id] : null;
    const cont = state.continuity[unit.id];
    const fight = unitFight(unit);
    const joint = unitJoint(unit);
    const contLine = cont
      ? `<div class="sb-line"><b>衔接帧</b> ${escapeHtml(cont.name)}${cont.cropped ? "（局部）" : ""}${
          cont.from ? ` ← ${escapeHtml(cont.from)} 末帧` : ""
        }</div>`
      : "";
    const frameLine =
      firstFrame || lastFrame
        ? `<div class="sb-line"><b>首尾帧</b> ${escapeHtml(
            `${firstFrame ? `首 ${firstFrame.name}` : "首 -"} · ${lastFrame ? `尾 ${lastFrame.name}` : "尾 -"}`
          )}${lastFrame && !firstFrame ? "（缺首帧，规则上不建议开视频）" : ""}</div>`
        : "";
    return `
      <article class="sb-card sb-tier-${unit.tier} ${applied ? "is-applied" : ""} ${
        verdict === "pass" ? "is-pass" : verdict === "fail" ? "is-fail" : ""
      }" data-id="${escapeHtml(unit.id)}">
        <div class="sb-card-head">
          <span class="sb-code">${escapeHtml(unit.id)}</span>
          <span class="sb-tier ${unit.tier}">${unit.tier}</span>
          <span class="sb-card-meta">
            ${unit.durationText ? `<span>${escapeHtml(unit.durationText)}</span>` : ""}
            ${unit.shot ? `<span>· ${escapeHtml(unit.shot)}</span>` : ""}
            ${unit.camera ? `<span>· ${escapeHtml(unit.camera)}</span>` : ""}
          </span>
          <span class="sb-fight ${fight.on ? "on" : ""}" data-act="fight" title="武打 LoRA：${
            fight.on ? "开" : "关"
          }（${fight.manual ? "手动" : fight.autoOff ? "自动已关" : "按分镜自动"}），点击切换">武打${fight.manual ? "·手动" : ""}</span>
          <span class="sb-joint ${joint}" title="接点：${JOINT_LABEL[joint]} · ${JOINT_HINT[joint]}">${JOINT_LABEL[joint]}</span>
          ${
            unverified
              ? `<span class="sb-joint hard" title="缺 14 挂图清单：图位按素材编号猜的，未与清单校验">未校验</span>`
              : ""
          }
          <span class="sb-verdict ${verdict}" data-act="verdict" title="验收：点击切换 待检 → 合格 → 不合格">${verdictLabel}</span>
          <span class="sb-check" title="${stale ? "上游改动过，这一段需要重跑" : applied ? "已应用" : ""}">${
            applied ? "✓" : stale ? "⟳" : ""
          }</span>
        </div>
        <div class="sb-zh ${expanded ? "open" : ""}">${escapeHtml(unit.promptZh || "（无中文提示词）")}</div>
        ${unit.promptEn ? `<div class="sb-en ${expanded ? "open" : ""}">${escapeHtml(unit.promptEn)}</div>` : ""}
        ${unit.audio ? `<div class="sb-line"><b>对白／音效</b> ${escapeHtml(unit.audio)}</div>` : ""}
        ${
          unit.retention && expanded
            ? `<div class="sb-line"><b>保留</b> ${escapeHtml(unit.retention)}</div>`
            : ""
        }
        ${
          expanded
            ? `<div class="sb-line"><b>接点</b> ${escapeHtml(jointLine(unit, joint))}</div>`
            : ""
        }
        ${
          expanded && unit.firstFramePrompt
            ? `<div class="sb-line"><b>首帧提示词</b> ${escapeHtml(unit.firstFramePrompt)}</div>`
            : ""
        }
        ${
          expanded && unit.lastFramePrompt
            ? `<div class="sb-line"><b>尾帧提示词</b> ${escapeHtml(unit.lastFramePrompt)}</div>`
            : ""
        }
        ${
          expanded && unit.negative
            ? `<div class="sb-line"><b>本镜负向</b> ${escapeHtml(unit.negative)}</div>`
            : ""
        }
        ${
          expanded && unit.acceptance
            ? `<div class="sb-line"><b>首尾帧验收</b> ${escapeHtml(unit.acceptance)}</div>`
            : ""
        }
        ${
          expanded && unit.risk
            ? `<div class="sb-line"><b>风险</b> ${escapeHtml(unit.risk)}</div>`
            : ""
        }
        ${assets}
        ${pictureLine}
        ${imageLine}
        ${libLine}
        ${frameLine}
        ${contLine}
        ${
          shot && shot.filename
            ? `<div class="sb-video"><b>视频</b> ${escapeHtml(shot.filename)}${
                verdict === "pass" ? " · 合格" : verdict === "fail" ? " · 不合格" : ""
              }</div>`
            : ""
        }
        <div class="sb-params" title="采样器 ${escapeHtml(unit.params?.sampler || "")} / 调度器 ${escapeHtml(
          unit.params?.scheduler || ""
        )} · shift ${escapeHtml(unit.params?.shift ?? "")} · 降噪 ${escapeHtml(
          unit.params?.denoise ?? ""
        )} · 候选 ${escapeHtml(unit.params?.candidates ?? "")}">${escapeHtml(paramsLine(unit, expanded))}</div>
        <div class="sb-actions">
          <button class="sb-btn primary" data-act="all">① 应用这一镜</button>
          <button class="sb-btn" data-act="copy">复制提示词</button>
          ${
            shot && shot.filename
              ? `<button class="sb-btn" data-act="watch">看视频</button>
                 <button class="sb-btn ok" data-act="pass">合格</button>
                 <button class="sb-btn bad" data-act="fail">不合格</button>`
              : ""
          }
          ${
            prevShot
              ? `<button class="sb-btn" data-act="sample" title="从上一镜输出的最后一帧取图，可拖框裁出局部">${
                  cont ? "重取末帧" : "取上一镜末帧"
                }</button>`
              : ""
          }
          <button class="sb-btn dim" data-act="expand">${expanded ? "收起" : "更多"}</button>
        </div>
        ${
          expanded
            ? `<div class="sb-actions">
                <button class="sb-btn" data-act="prompt">只写提示词</button>
                <button class="sb-btn" data-act="params">只写参数</button>
              </div>`
            : ""
        }
        <div class="sb-msg" data-role="msg"></div>
      </article>
    `;
  }

  function renderList() {
    renderProgress();
    if (!state.doc || !state.doc.units.length) {
      if (state.raw) {
        const candidates = String(state.raw)
          .split("\n")
          .filter((line) => /S\d{1,2}\s*[-_ ]?\s*U\d+/i.test(line) || /镜号|镜头|分镜/.test(line))
          .slice(0, 6)
          .map((line) => line.trim().slice(0, 90))
          .join("\n");
        el.list.innerHTML = `
          <div class="sb-empty">
            <div><b>文件已经读进来了，但没找到“执行卡”标题。</b></div>
            <div class="sb-hint">只要标题里出现 <b>S02-U01</b> 这样的镜号就能认。下面是最小格式：</div>
            <pre class="sb-sample">### S02-U01｜8 秒｜大全｜固定机位
- **素材：**S-01 场景板
- **提示词（中）：**空教室，斜光……
- **Prompt（英）：**empty classroom, ...</pre>
            <div class="sb-hint">宽松规则：标题 # 可有可无，竖线 ｜ 或 / 都行，S02U01 也认；字段名用 素材 / 提示词 / Prompt / 对白 / 接点 开头即可。</div>
            <div class="sb-hint">文件字数：${String(state.raw).length}。下面是文件里像镜号的行：</div>
            <pre class="sb-sample">${escapeHtml(candidates || "（没找到含 S02-U01 这类镜号的行）")}</pre>
            <div class="sb-hint">文件开头（确认没导错文件）：</div>
            <pre class="sb-sample">${escapeHtml(String(state.raw).slice(0, 300))}</pre>
            <div class="sb-hint">如果你导入的是 .docx，请先在 Word 里「另存为」.md 或 .txt，再导入。</div>
          </div>`;
      } else {
        el.list.innerHTML = `
          <div class="sb-empty">
            <div><b>还没有分镜内容。</b>点右上角「导入分镜」选择 .md 文件，或把文件拖进面板、用「粘贴」贴入文本。</div>
            <div class="sb-hint">识别格式：<code>### S02-U01｜8 秒｜大全｜固定机位</code>，下接 <code>- **提示词（中）：**</code> / <code>- **Prompt（英）：**</code> 等行。</div>
            <div class="sb-hint">解析后会按场次列出每个单元，并把 A／B／C 档位参数一起算好。</div>
          </div>`;
      }
      return;
    }

    const units = visibleUnits();
    if (!units.length) {
      el.list.innerHTML = `<div class="sb-empty">没有匹配的单元。</div>`;
      return;
    }

    const limit = state.renderLimit || 80;
    const shown = units.slice(0, limit);
    let html = "";
    let lastScene = null;
    for (const unit of shown) {
      if (unit.scene !== lastScene) {
        lastScene = unit.scene;
        const scene = state.doc.scenes.find((item) => item.no === unit.scene);
        const count = scene ? scene.units.length : units.filter((u) => u.scene === unit.scene).length;
        html += `<div class="sb-scene-head">场 ${unit.scene}${
          scene && scene.name ? ` · ${escapeHtml(scene.name)}` : ""
        }<span class="sb-muted">（${count} 单元）</span></div>`;
        if (scene && scene.note) {
          html += `<div class="sb-scene-note">${escapeHtml(scene.note)}</div>`;
        }
      }
      html += cardHtml(unit);
    }
    if (units.length > shown.length) {
      html += `<button class="sb-btn sb-more" data-act="more">显示更多（还有 ${units.length - shown.length} 个）</button>`;
    }
    el.list.innerHTML = html;
  }

  function renderAll() {
    renderSummary();
    renderChips();
    renderTiers();
    renderOverview();
    renderAssets();
    renderList();
    renderNodeSelects();
    renderPlanRow();
  }

  function findUnit(id) {
    return state.doc ? state.doc.units.find((unit) => unit.id === id) : null;
  }

  function ensureTargets() {
    const ids = settings().nodeIds;
    const targets = {
      positive: getNodeById(app, ids.positive),
      negative: getNodeById(app, ids.negative),
      sampler: getNodeById(app, ids.sampler),
      latent: getNodeById(app, ids.latent),
      image: getNodeById(app, ids.image),
    };
    if (!targets.positive || !targets.sampler || !targets.latent || !targets.image) {
      const auto = autoDetectTargets(app);
      if (!targets.positive && auto.positive) {
        targets.positive = auto.positive;
        ids.positive = String(auto.positive.id);
      }
      if (!targets.negative && auto.negative) {
        targets.negative = auto.negative;
        ids.negative = String(auto.negative.id);
      }
      if (!targets.sampler && auto.sampler) {
        targets.sampler = auto.sampler;
        ids.sampler = String(auto.sampler.id);
      }
      if (!targets.latent && auto.latent) {
        targets.latent = auto.latent;
        ids.latent = String(auto.latent.id);
      }
      if (!targets.image && auto.image) {
        targets.image = auto.image;
        ids.image = String(auto.image.id);
      }
      syncNodeSelects();
    }
    return targets;
  }

  function applyPromptToUnit(unit) {
    const planNode = findH3PlanNode(app);
    const plan = planInfoSafe();
    if (plan && plan.shots.length) {
      // 参考位可能被前端收起，先按本镜素材数量补回来，再生成用途说明与规则前缀
      const need = unitPicturePicks(unit).picks.length;
      if (need) ensureReferenceSlots(app, need);
      // 应用前确保 Plan 里有自动生成的参考图规则
      ensurePlanRulePrefix();
      const target = state.planIndex == null ? plan.active : state.planIndex;
      const result = writeH3Shot(app, target, { prompt: buildPlanPrompt(unit, lastVideoBound) });
      if (!result.ok) return { ok: false, message: result.message };
      state.planIndex = result.index;
      renderPlanRow();
      const assetCount = (unit.assets || []).length;
      const warn =
        assetCount && !hasReferenceConditioning(app)
          ? "；注意：当前工作流没有启用的 Ref2V 节点，素材不会参与生成"
          : "";
      return {
        ok: true,
        message: `提示词已写入 H3 计划第 ${result.index + 1} 镜（${result.id}）${warn}`,
      };
    }
    if (planNode && !plan) {
      return { ok: false, message: "找到 H3 计划节点，但 plan_json 解析失败，未写入" };
    }

    const targets = ensureTargets();
    // 原生 Ref2V（终极篇）：提示词入口是 Ref2V.prompt 上游的文本节点，写英文结构
    const promptEntry = findPromptEntry(app);
    const promptNode = (promptEntry && promptEntry.textNode) || targets.positive;
    if (!promptNode) return { ok: false, message: "未找到正向提示词节点，请先打开工作流" };
    const stockRef2V = referenceImageSlots(app).length > 0;
    const text = stockRef2V
      ? buildPlanPrompt(unit, lastVideoBound)
      : buildPrompt(unit, { mode: settings().mode, quality: settings().quality });
    if (!text) return { ok: false, message: "该单元没有提示词内容" };
    if (!setPromptText(app, promptNode, text)) {
      return { ok: false, message: "正向节点没有可写入的文本控件" };
    }
    let message = stockRef2V ? `提示词已写入文本节点 #${promptNode.id}（英文结构）` : "提示词已写入";
    if (settings().syncNegative && targets.negative) {
      setPromptText(app, targets.negative, settings().negative);
      message += " + 负面词";
    }
    return { ok: true, message };
  }

  function applyParamsToUnit(unit, options = {}) {
    const plan = planInfoSafe();
    if (plan && plan.shots.length) {
      const seed = settings().randomSeed
        ? Math.floor(Math.random() * 4294967295)
        : Math.max(0, Math.floor(Number(settings().seed) || 0));
      const target = state.planIndex == null ? plan.active : state.planIndex;
      const seconds =
        Number(unit.duration) > 0
          ? Number(unit.duration)
          : Number(unit.params.frames) / (Number(unit.params.fps) || 16);
      const frames = Number(unit.frames) > 0 ? Number(unit.frames) : alignedFrames(seconds);
      const steps = finalStepsValue(unit);
      const result = writeH3Shot(app, target, { steps, seed: String(seed), length: frames });
      if (!result.ok) return { ok: false, message: result.message };
      // 成片像素档：面板上填过才改计划宽高；没填就保持工作流原来的
      let resolutionNote = "";
      if (!state.draftBase && Number(settings().mpFinal) > 0) {
        const current = getPlanResolution(app);
        const size = sizeForMegapixels(
          Number(settings().mpFinal),
          current ? current.width : unit.params.width,
          current ? current.height : unit.params.height
        );
        if (size && setPlanResolution(app, size.width, size.height).ok) {
          resolutionNote = `、画幅 ${size.width}×${size.height}`;
        }
      }
      const fpsFixed = ensureH3Fps(app);
      state.planIndex = result.index;
      renderPlanRow();
      return {
        ok: true,
        message: `H3 计划第 ${result.index + 1} 镜：步数 ${steps}、种子 ${seed}、时长 ${frames} 帧（${(frames / 24).toFixed(
          1
        )} 秒）${resolutionNote}；采样器由计划节点控制，未改${
          state.draftBase ? `；草稿运行时临时 ${draftStepsValue()} 步` : ""
        }${fpsFixed.length ? `；已把 H3 帧率修正为 24（节点 ${fpsFixed.join("、")}）` : ""}`,
      };
    }
    if (findH3PlanNode(app) && !plan) {
      return { ok: false, message: "找到 H3 计划节点，但 plan_json 解析失败，参数未写" };
    }

    const targets = ensureTargets();
    const result = applyUnitParams(app, unit, settings(), targets, options);
    if (!result.ok) {
      return { ok: false, message: "没找到可写入的参数控件（工作流为空？）" };
    }
    let message = `参数已写入：${result.done.join("、")}`;
    if (result.tuned) message += "；步数/CFG/采样器沿用工作流里调好的设定";
    if (result.adjusted && result.adjusted.length) {
      message += `；已按 ${result.modelName} 规则自动校正：${result.adjusted.join("、")}`;
    }
    if (result.missing.length) {
      message += `（这个工作流没有：${friendlyMissing(result.missing).join("、")}，已跳过）`;
    }
    return { ok: true, message };
  }

  function friendlyMissing(list) {
    const map = {
      宽: "画幅节点",
      高: "画幅节点",
      帧数: "画幅节点",
      时长: "时长控件",
      帧率: "帧率控件",
      输出前缀: "保存节点",
      shift: "shift 控件",
    };
    return Array.from(new Set(list.map((item) => map[item] || item)));
  }

  /** 这一镜「应用」时的参数指纹：内容没变时重复应用不作废下游 */
  function unitFingerprint(unit) {
    return [
      unit.promptEn || "",
      unit.promptZh || "",
      (unit.assets || []).join(","),
      unit.frames || 0,
      (unit.audioRefs || []).map((ref) => ref.code || ref.name || "").join(","),
      typeof state.fight[unit.id] === "boolean" ? String(state.fight[unit.id]) : "",
      String(settings().seed),
      settings().randomSeed ? "random" : "fixed",
      state.quality || "",
    ].join("|");
  }

  /** 续接链：重跑某段后，下游靠它尾帧续接的段全部作废；遇到首帧锚定 / 硬切就断链 */
  function invalidateDownstream(unit) {
    const units = (state.doc && state.doc.units) || [];
    const at = units.findIndex((item) => item.id === unit.id);
    if (at < 0) return [];
    const dropped = [];
    for (let i = at + 1; i < units.length; i += 1) {
      const next = units[i];
      if (!next.continuityFromPrev || unitJoint(next) === "hard") break;
      if (!state.applied[next.id]) continue;
      delete state.applied[next.id];
      state.stale[next.id] = Date.now();
      // 作废的段重新勾上，自动模式会按顺序补跑它们
      state.selected[next.id] = true;
      dropped.push(next.id);
    }
    return dropped;
  }

  /** 记住某镜新出的成片：画面换了，下游靠它尾帧续接的段一律作废 */
  function recordShot(unitId, video) {
    state.shots[unitId] = video;
    state.videos[unitId] = video;
    // 这一段的成片更新了：由它尾巴抽出来的关键帧全部作废，下游应用时会重新抽帧
    let staleKeyframes = 0;
    libraryFiles().forEach((entry) => {
      if (entry && entry.extracted && entry.extractedFrom && entry.extractedFrom.unitId === unitId) {
        entry.uploadedName = "";
        entry.extractedDirty = true;
        staleKeyframes += 1;
      }
    });
    if (staleKeyframes) saveLibraryStore();
    const unit = state.doc && state.doc.units.find((item) => item.id === unitId);
    if (!unit) return [];
    const dropped = invalidateDownstream(unit);
    if (dropped.length) {
      logLine(
        `${unitId} 重新出片 → 下游续接段作废，需要重跑：${dropped.slice(0, 6).join("、")}${dropped.length > 6 ? "…" : ""}`,
        "warn"
      );
    }
    return dropped;
  }

  /**
   * 从 ComfyUI 输出目录回填成片：
   *  - 普通工作流按输出前缀 `<单元编号>_` 对到单元；
   *  - H3 计划链式工作流按 h3_chains/<run>/segments 里的 shotId 对到单元（一次排队会连续生成多段）。
   * 回填的同时把「状态 / 已做进度」也标成已完成，避免 70 个成片却只显示第一镜完成。
   */
  let syncingOutputs = false;
  async function syncVideosFromOutputs(options = {}) {
    const units = (state.doc && state.doc.units) || [];
    if (!units.length) return { ok: false, filled: 0 };
    if (syncingOutputs) return { ok: false, busy: true, filled: 0 };
    syncingOutputs = true;
    try {
      let chainRun = "";
      try {
        chainRun = readH3RunName(app) || "";
      } catch (error) {
        chainRun = "";
      }
      const query = `limit=3000${chainRun ? `&chain_run=${encodeURIComponent(chainRun)}` : ""}`;
      let data = null;
      try {
        const response = await api.fetchApi(`/storyboard/outputs?${query}`, { cache: "no-store" });
        if (!response.ok) {
          if (!options.silent) toast(`读取输出目录失败：HTTP ${response.status}`, "err");
          return { ok: false, filled: 0 };
        }
        data = await response.json();
      } catch (error) {
        if (!options.silent) {
          toast(`读取输出目录失败：${error && error.message ? error.message : error}`, "err");
        }
        return { ok: false, filled: 0 };
      }
      const items = data && Array.isArray(data.items) ? data.items : [];
      const chainCount = data && data.chainCount != null ? Number(data.chainCount) || 0 : null;
      // 前端已更新但后端没重启时，后端还不认识 chain_run：把原因说清楚，别让人以为功能坏了
      if (chainRun && data && data.chainScan !== true && !backendChainWarned) {
        backendChainWarned = true;
        const hint = "服务器后端还是旧版接口（不认识 chain_run）：重启 ComfyUI 后再点「同步成片」";
        logLine(hint, "err");
        if (!options.silent) toast(hint, "err");
      }
      const scanNote = `（扫到 ${items.length} 条输出${chainCount !== null ? `，链式分段 ${chainCount} 条` : ""}${
        chainRun ? `，run=${chainRun}` : ""
      }）`;
      // 旧版插件不写 plan.json 时，用工作流 Plan 节点里的 shots 顺序给链式分段补分镜 id
      let planShotIds = [];
      try {
        const info = readH3Plan(app);
        if (info && Array.isArray(info.shots)) {
          planShotIds = info.shots.map((shot) => String((shot && shot.id) || ""));
        }
      } catch (error) {
        planShotIds = [];
      }
      // items 按修改时间倒序：每个单元只取最新的一条
      const latest = new Map();
      for (const item of items) {
        const unitId = unitIdFromOutputItem(item, units, planShotIds);
        if (!unitId || latest.has(unitId)) continue;
        latest.set(unitId, item);
      }
      let filled = 0;
      let updated = 0;
      const applied = state.applied || {};
      // 本批次的起点：已应用 / 已有成片里最早的时间；早于它太多的输出文件属于上一批同编号单元
      const knownTimes = [];
      Object.values(applied)
        .map((value) => Number(value) || 0)
        .filter((value) => value > 0)
        .forEach((value) => knownTimes.push(value));
      Object.values(state.videos || {})
        .map((video) => Number(video && video.at) || 0)
        .filter((value) => value > 0)
        .forEach((value) => knownTimes.push(value));
      const batchStart = knownTimes.length ? Math.min(...knownTimes) - 30 * 60 * 1000 : 0;
      const allowChain = !!options.forceAll || !!options.allowChain;
      for (const [unitId, item] of latest) {
        const existing = state.videos[unitId];
        const hasExisting = !!(existing && existing.filename);
        const itemAt = Math.round((Number(item.mtime) || 0) * 1000) || Date.now();
        if (hasExisting) {
          // 已有成片：只有同为回填来的、且这次扫到更新的文件（链式重跑会产生新版本）才替换；
          // 别的只要状态没勾上就顺手补上（旧版本只填成片没标状态）
          const newer = !!existing.fromOutputs && itemAt > (Number(existing.at) || 0) + 1500;
          if (!newer) {
            if (!state.applied[unitId]) {
              state.applied[unitId] = Number(existing.at) || itemAt;
              state.selected[unitId] = false;
              delete state.stale[unitId];
              updated += 1;
            }
            continue;
          }
        } else {
          // 自动轮询只补「本批次确实做过（应用/生成过）或时间落在本批次内」的单元，
          // 以及正在跑的 H3 链式分段（同一 run_name 复用时，上一批旧分段不顶替本批）
          const inBatch = batchStart > 0 && itemAt >= batchStart;
          const chainOk = !!item.chain && allowChain && (batchStart === 0 || inBatch);
          if (!options.forceAll && !applied[unitId] && !inBatch && !chainOk) continue;
        }
        const unit = units.find((entry) => entry.id === unitId);
        const video = {
          filename: item.filename,
          subfolder: item.subfolder || "",
          type: item.type || "output",
          frames: Number((unit && unit.frames) || 0) || 0,
          at: itemAt,
          fromOutputs: true,
          ...(item.chain ? { shotId: item.shotId || "", chain: true } : {}),
        };
        state.videos[unitId] = video;
        state.shots[unitId] = video;
        if (!state.applied[unitId]) state.applied[unitId] = itemAt;
        state.selected[unitId] = false;
        delete state.stale[unitId];
        if (hasExisting) updated += 1;
        else filled += 1;
      }
      if (filled || updated) {
        persist();
        renderOverview();
        renderProgress();
        renderList();
        const tail = `${filled ? `补回 ${filled} 个` : ""}${filled && updated ? "，" : ""}${
          updated ? `更新 ${updated} 个` : ""
        }`;
        if (!options.silent) {
          logLine(`已从 ComfyUI 输出目录同步成片：${tail}${scanNote}`, "ok");
          toast(`已同步成片：${tail}`, "ok");
        }
      } else if (!options.silent) {
        toast(`没有发现清单缺少的成片${scanNote}`, "ok");
        logLine(`同步成片：没有变化${scanNote}`, "info");
      }
      return { ok: true, filled, updated, scanned: latest.size, chainCount };
    } finally {
      syncingOutputs = false;
    }
  }

  function markApplied(unit, ok) {
    let dropped = [];
    if (ok) {
      const fingerprint = unitFingerprint(unit);
      const changed = !!state.fingerprint[unit.id] && state.fingerprint[unit.id] !== fingerprint;
      state.fingerprint[unit.id] = fingerprint;
      state.applied[unit.id] = Date.now();
      delete state.stale[unit.id];
      if (changed) dropped = invalidateDownstream(unit);
      if (dropped.length) {
        logLine(
          `${unit.id} 的参数 / 素材变过 → 下游续接段作废，需要重跑：${dropped.slice(0, 6).join("、")}${
            dropped.length > 6 ? "…" : ""
          }`,
          "warn"
        );
      }
      persist();
    }
    if (state.hideDone && ok) {
      renderList();
    } else if (dropped.length) {
      renderList();
    } else {
      const card = el.list.querySelector(`[data-id="${unit.id}"]`);
      if (card) {
        card.classList.toggle("is-applied", !!state.applied[unit.id]);
        const check = card.querySelector(".sb-check");
        if (check) check.textContent = state.applied[unit.id] ? "✓" : state.stale[unit.id] ? "⟳" : "";
      }
    }
    renderProgress();
    renderOverview();
  }

  function setCardMessage(unit, message, kind) {
    const card = el.list.querySelector(`[data-id="${unit.id}"]`);
    if (!card) return;
    const box = card.querySelector('[data-role="msg"]');
    if (!box) return;
    box.textContent = message;
    box.className = `sb-msg ${kind || ""}`;
  }

  let lastModelCheck = 0;
  let modelDownloading = false;

  const MODEL_FILE_RE = /\.(safetensors|gguf|ckpt|pt)$/i;

  function normalizeModelName(value) {
    return String(value || "")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "");
  }

  /** 工作流引用的文件名是否已经存在于本地 loras 列表 */
  function modelPresent(localList, value) {
    const name = normalizeModelName(value);
    if (!name) return true;
    const base = name.split("/").pop();
    return (localList || []).some(
      (file) => file === name || file.endsWith(`/${name}`) || file === base
    );
  }

  /** 找出工作流里引用了登记模型（含等价别名）但本地缺失的控件 */
  function findModelRefs(items, localList) {
    const refs = [];
    const nodes = getNodes(app);
    for (const item of items) {
      for (const node of nodes) {
        for (const widget of node.widgets || []) {
          const value = String((widget && widget.value) || "");
          if (!value || !MODEL_FILE_RE.test(value)) continue;
          const lower = value.toLowerCase();
          const direct = value.includes(item.name);
          const alias =
            !direct &&
            (item.aliases || []).some((part) => lower.includes(String(part).toLowerCase()));
          if (!direct && !alias) continue;
          if (modelPresent(localList, value)) continue;
          refs.push({ item, node, widget, value, direct });
        }
      }
    }
    return refs;
  }

  /** 加载工作流时：引用了缺失的登记模型就自动下载；已存在则跳过 */
  async function maybeEnsureModels(force = false) {
    if (modelDownloading) return;
    const now = Date.now();
    if (!force && now - lastModelCheck < 30000) return;
    lastModelCheck = now;
    try {
      const response = await fetch("/storyboard/models/status");
      if (!response.ok) return;
      const data = await response.json();
      const items = data.items || [];
      if (!items.length) return;
      const refs = findModelRefs(items, data.loras || []);
      if (!refs.length) return;
      const names = Array.from(new Set(refs.map((ref) => ref.item.name)));

      let resultItems = [];
      if (names.some((name) => !items.find((item) => item.name === name && item.exists))) {
        modelDownloading = true;
        toast(`检测到工作流缺少模型，开始自动下载：${names.join("、")}`, "ok");
        const ensure = await fetch("/storyboard/models/ensure", { method: "POST" });
        if (ensure.ok) {
          const result = await ensure.json();
          resultItems = result.items || [];
        }
      }

      const ready = new Set(
        resultItems
          .filter((item) => item.status === "downloaded" || item.status === "skipped")
          .map((item) => item.name)
      );
      items.filter((item) => item.exists).forEach((item) => ready.add(item.name));

      // 第三方等价文件缺失时，把控件改到官方模型
      const switched = [];
      for (const ref of refs) {
        if (!ready.has(ref.item.name) || ref.value.includes(ref.item.name)) continue;
        ref.widget.value = ref.item.name;
        if (typeof ref.node.onWidgetChanged === "function") {
          try {
            ref.node.onWidgetChanged(ref.widget.name, ref.item.name, undefined, ref.widget);
          } catch (error) {
            /* 老节点没有该回调 */
          }
        }
        switched.push(`${ref.value} → ${ref.item.name}`);
      }
      if (switched.length && app.graph && typeof app.graph.setDirtyCanvas === "function") {
        app.graph.setDirtyCanvas(true, true);
      }

      const done = resultItems.filter((item) => item.status === "downloaded");
      const failed = resultItems.filter((item) => item.status === "error");
      if (done.length) {
        toast(
          `模型已补齐：${done.map((item) => item.name).join("、")}；已指向官方文件，可直接运行（下拉列表要刷新页面才会显示）`,
          "ok"
        );
      } else if (switched.length && !done.length) {
        toast(`已改用官方模型（本地已存在，跳过下载）：${switched.join("、")}`, "ok");
      }
      if (failed.length) {
        toast(
          `模型下载失败：${failed.map((item) => `${item.name}（${item.error}）`).join("；")}`,
          "err"
        );
      }
    } catch (error) {
      /* 后端没有该接口时静默跳过 */
    } finally {
      modelDownloading = false;
    }
  }

  /** 打开/切换工作流后自动检查一次模型 */
  function installWorkflowLoadHook() {
    if (!app || typeof app.loadGraphData !== "function" || app.__sbModelHooked) return;
    const original = app.loadGraphData.bind(app);
    app.loadGraphData = function (...args) {
      const result = original(...args);
      Promise.resolve(result).then(
        () => maybeEnsureModels(true),
        () => {}
      );
      return result;
    };
    app.__sbModelHooked = true;
  }

  /** 默认画质档是草稿：工作流一认出来就先建好 draftBase，手动写镜也按草稿走 */
  function ensureQualityMode() {
    if (state.quality === "final" || state.draftBase) return;
    const info = getPlanResolution(app);
    const native = info ? null : readResolutionSettings(app);
    const hasSampler = info || native ? false : readSamplerSteps(app) != null;
    if (!info && !native && !hasSampler) return;
    enterDraft(true);
  }

  /** 参考视频跟着分镜走：没导入分镜就停用加载视频节点；导入后只启用已经选了文件的 */
  function syncReferenceVideos() {
    const hasDoc = !!(state.doc && state.doc.units.length);
    const count = setLoadVideosEnabled(app, hasDoc);
    if (!count) return;
    logLine(
      hasDoc ? `已按分镜启用 ${count} 个加载视频节点` : `未导入分镜：已停用 ${count} 个加载视频节点`,
      hasDoc ? "ok" : "warn"
    );
  }

  function refreshReady() {
    installWorkflowLoadHook();
    ensureQualityMode();
    syncReferenceVideos();
    maybeEnsureModels();
    const ready = el.ready;
    if (!state.doc || !state.doc.units.length) {
      ready.className = "sb-ready";
      el["ready-text"].textContent = state.raw
        ? "已读入文件，但没找到镜号标题：看下方列表里的格式说明"
        : "还没有导入分镜：先点右上角「导入分镜」";
      return;
    }
    const graphNodes = (app.graph && (app.graph.nodes || app.graph._nodes)) || [];
    if (!graphNodes.length) {
      ready.className = "sb-ready";
      el["ready-text"].textContent = "还没有打开工作流：先在 ComfyUI 打开一个图生视频工作流";
      return;
    }
    const h3 = planInfoSafe();
    if (h3 && h3.shots.length) {
      ready.className = "sb-ready ok";
      const fpsFixed = ensureH3Fps(app);
      const refSlots = referenceImageSlots(app).length;
      const refHint = refSlots
        ? `；参考图：Ref2V Picture 1-${refSlots}（按镜自动填）`
        : hasReferenceConditioning(app)
          ? ""
          : "；参考素材不生效（当前工作流没有 Ref2V 节点）";
      el["ready-text"].textContent = `工作流已就绪：H3 计划 ${h3.shots.length} 镜；素材入口 ${describeImageEntry(
        findImageEntry(app)
      )}${refHint}${fpsFixed.length ? `；已修正 H3 帧率 24（节点 ${fpsFixed.join("、")}）` : ""}`;
      renderPlanRow();
      return;
    }
    const ids = settings().nodeIds;
    const before = `${ids.positive}|${ids.negative}|${ids.sampler}|${ids.latent}`;
    try {
      ensureTargets();
    } catch (error) {
      /* 忽略 */
    }
    if (before !== `${ids.positive}|${ids.negative}|${ids.sampler}|${ids.latent}`) {
      renderNodeSelects();
    }
    const missing = [];
    if (!getNodeById(app, ids.positive)) missing.push("提示词框");
    if (!getNodeById(app, ids.sampler)) missing.push("采样器");
    const refSlots = referenceImageSlots(app).length;
    // 原生 Ref2V 自带画幅入口（ResolutionSelector），没有独立宽高节点也算就绪
    if (!getNodeById(app, ids.latent) && !refSlots) missing.push("画幅节点");
    if (!missing.length) {
      ready.className = "sb-ready ok";
      el["ready-text"].textContent =
        `工作流已就绪：提示词 #${ids.positive}、采样器 #${ids.sampler}` +
        `${ids.latent ? `、画幅 #${ids.latent}` : ""}；素材入口 ${describeImageEntry(findImageEntry(app))}` +
        (refSlots
          ? `；参考图 Picture 1-${refSlots}、参考音频 ${referenceAudioSlots(app).length} 路（按镜自动填）`
          : "");
    } else {
      ready.className = "sb-ready";
      el["ready-text"].textContent = `还差：${missing.join("、")}。点「重新识别」，或到高级设置手动选`;
    }
  }

  function findNextUnit() {
    return visibleUnits().find((unit) => !state.applied[unit.id]) || null;
  }

  /** 把一镜写进工作流（提示词 / 参数 / 素材），返回是否成功与回执 */
  async function applyUnitCore(unit) {
    appliedUnitId = unit.id;
    // 先接素材与上一镜视频：提示词里要按实际接上的 <Video 1> 写衔接说明
    const image = await applyVisualToUnit(unit);
    const prompt = applyPromptToUnit(unit);
    // 原生 Ref2V 的草稿状态记在 draftBase.native 里，写入时统一按草稿像素档/步数走
    const nativeDraft = !!(state.draftBase && state.draftBase.native);
    const params = applyParamsToUnit(unit, {
      megapixels: nativeDraft ? draftMegapixelsValue() : finalMegapixelsValue(),
      draftSteps: nativeDraft ? draftStepsValue() : null,
      // 成片步数：面板上填过就用填的，没填走单元档位
      steps: nativeDraft ? null : finalStepsValue(unit),
    });
    const fight = applyUnitFight(unit);
    const ok = prompt.ok && params.ok && image.ok;
    const detail = [image.message, prompt.message, params.message, fight.message].filter(Boolean).join("；");
    return { ok, detail };
  }

  async function applyNextUnit() {
    if (applying) return;
    if (!state.doc || !state.doc.units.length) {
      toast("先导入分镜文档，再点这里", "err");
      return;
    }
    const unit = findNextUnit();
    if (!unit) {
      toast("这一批都做完了，可以去剪辑了", "ok");
      return;
    }
    applying = true;
    el.next.disabled = true;
    try {
      const { ok, detail } = await applyUnitCore(unit);
      markApplied(unit, ok);
      if (ok) advancePlanAfterApply();
      setCardMessage(unit, detail, ok ? "ok" : "err");
      const card = el.list.querySelector(`[data-id="${unit.id}"]`);
      if (card) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
      toast(ok ? `${unit.id} 已写入，回 ComfyUI 点「运行」` : `${unit.id}：${detail}`, ok ? "ok" : "err");
      refreshReady();
    } catch (error) {
      toast(`应用失败：${error && error.message ? error.message : error}`, "err");
    } finally {
      applying = false;
      el.next.disabled = false;
    }
  }

  // ---------- 全自动：应用 → 排队 → 等完成 → 下一镜 ----------

  const AUTO_HINT = "开启后自动：应用 → 排队 → 等生成完成 → 下一镜";

  function setAutoStatus(text) {
    // 状态写进 state：切页签重建面板后还能看到自动模式停在哪、为什么停
    state.autoNote = text || "";
    persist();
    if (!el["auto-text"]) return;
    el["auto-text"].textContent = text || AUTO_HINT;
  }

  /**
   * 自动模式只看总清单的勾选：勾着就跑，跑完自动取消。
   * 合格/不合格是人工标记，不参与选镜。
   */
  function nextAutoUnit() {
    const units = state.doc ? state.doc.units : [];
    // 只看总清单的勾选：勾着就跑，跑完自动取消。验收结论不参与调度
    return units.find((unit) => isPicked(unit)) || null;
  }

  /** 当前自动模式要跑的范围（判断文案用） */
  function autoScope() {
    const units = state.doc ? state.doc.units : [];
    return { mode: "fresh", units: units.filter((unit) => isPicked(unit)) };
  }

  /** 提交当前画布到队列，返回 prompt_id */
  async function queueCurrentGraph() {
    if (autoStopRequested) return { ok: false, message: "已停止" };
    if (typeof api.queuePrompt !== "function") return { ok: false, message: "当前前端不支持排队接口" };
    let payload = null;
    try {
      payload = await app.graphToPrompt();
    } catch (error) {
      return { ok: false, message: "读取工作流失败" };
    }
    if (!payload || !payload.output) return { ok: false, message: "工作流是空的" };
    try {
      const response = await api.queuePrompt(0, payload);
      if (!response || !response.prompt_id) return { ok: false, message: "ComfyUI 没有接收这次排队" };
      if (response.node_errors && Object.keys(response.node_errors).length) {
        const nodeId = Object.keys(response.node_errors)[0];
        const first = response.node_errors[nodeId];
        const error = first && first.errors && first.errors[0];
        // ComfyUI 把具体字段放在 details 里，只显示 message 会丢失「哪个输入不对」
        const text = error
          ? [error.message, error.details, error.extra_info && error.extra_info.input_name ? `输入 ${error.extra_info.input_name}` : ""]
              .filter(Boolean)
              .join("：")
              .slice(0, 300)
          : "参数不合法";
        return { ok: false, message: `节点 #${nodeId}：${text}` };
      }
      return { ok: true, promptId: response.prompt_id };
    } catch (error) {
      const detail =
        error && error.response && error.response.error
          ? error.response.error.message || error.response.error
          : "";
      return { ok: false, message: String(detail || (error && error.message) || "排队失败") };
    }
  }

  /** 502/503/504、断网这类临时故障：等服务器恢复了还能接着跑，不该直接停 */
  const TRANSIENT_ERROR_RE =
    /^(50[234]|52\d)$|bad gateway|service unavailable|gateway timeout|failed to fetch|networkerror|load failed|network request failed|econnrefused|timed? ?out/i;

  function isTransientError(message) {
    return TRANSIENT_ERROR_RE.test(String(message || "").trim());
  }

  /** 等 ComfyUI 重新可用（重启/重建容器时通常几十秒），超时返回 false */
  async function waitForServer(timeoutMs = 120000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (autoStopRequested) return false;
      try {
        const response = await api.fetchApi("/system_stats", { cache: "no-store" });
        if (response.ok) return true;
      } catch (error) {
        /* 还没起来就继续等 */
      }
      await sleep(5000);
    }
    return false;
  }

  /** 释放服务器里的节点缓存（不卸载模型）：长片逐段跑时内存才不会一段段叠上去 */
  async function releaseServerMemory() {
    try {
      await api.fetchApi("/free", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ unload_models: false, free_memory: true }),
      });
      return true;
    } catch (error) {
      return false;
    }
  }

  /** 读服务器剩余内存（GB）；接口拿不到就返回 null */
  async function serverMemory() {
    try {
      const response = await api.fetchApi("/system_stats", { cache: "no-store" });
      if (!response.ok) return null;
      const data = await response.json();
      const system = (data && data.system) || {};
      const devices = Array.isArray(data && data.devices) ? data.devices : [];
      const sum = (key) => devices.reduce((total, item) => total + (Number(item && item[key]) || 0), 0);
      return {
        ramFree: (Number(system.ram_free) || 0) / 1073741824,
        vramFree: sum("vram_free") / 1073741824,
        vramTotal: sum("vram_total") / 1073741824,
      };
    } catch (error) {
      return null;
    }
  }

  /** 从 /history 的 status.messages 里提取具体失败原因（节点、异常） */
  function describeFailure(entry) {
    const messages = (entry && entry.status && entry.status.messages) || [];
    for (const item of messages) {
      if (!Array.isArray(item)) continue;
      const kind = item[0];
      const data = item[1] || {};
      if (kind === "execution_error") {
        const node = data.node_id != null ? `节点 #${data.node_id} ` : "";
        const type = data.node_type ? `${data.node_type}：` : "";
        const text = String(data.exception_message || data.exception_type || "")
          .split("\n")[0]
          .slice(0, 160);
        return `${node}${type}${text || "执行出错"}`;
      }
      if (kind === "execution_interrupted") return "执行被中断（有人点了取消，或服务器重启）";
    }
    return "生成失败，详情看 ComfyUI 控制台";
  }

  /** 查询某个 prompt 是否还在队列里；接口不可用时返回 null（不做判断） */
  async function promptInQueue(promptId) {
    try {
      const response = await api.fetchApi("/queue", { cache: "no-store" });
      if (!response.ok) return null;
      const data = await response.json();
      const ids = [];
      for (const item of [...(data.queue_running || []), ...(data.queue_pending || [])]) {
        if (Array.isArray(item) && item[1]) ids.push(item[1]);
      }
      return ids.includes(promptId);
    } catch (error) {
      return null;
    }
  }

  /** 等这一条任务在 /history 里出现完成状态 */
  async function waitForPrompt(promptId) {
    const started = Date.now();
    while (!autoStopRequested) {
      if (Date.now() - started > 6 * 60 * 60 * 1000) return { ok: false, message: "等待超时", videos: [] };
      try {
        const response = await api.fetchApi(`/history/${encodeURIComponent(promptId)}`, { cache: "no-store" });
        if (response.ok) {
          const data = await response.json();
          const entry = data && data[promptId];
          if (entry && entry.status && (entry.status.completed || entry.status.status_str)) {
            const failed = entry.status.status_str && entry.status.status_str !== "success";
            return {
              ok: !failed,
              message: failed ? describeFailure(entry) : "",
              videos: failed ? [] : collectOutputVideos(entry),
            };
          }
        }
      } catch (error) {
        /* 网络抖动就继续等 */
      }
      // 90 秒还没出现在 history、队列里也没有：多半是 ComfyUI 重启把任务丢了，
      // 不能傻等到 6 小时，交给上层重新排队。
      if (Date.now() - started > 90000) {
        const inQueue = await promptInQueue(promptId);
        if (inQueue === false) {
          return { ok: false, lost: true, message: "任务从队列里消失（ComfyUI 可能重启过）", videos: [] };
        }
      }
      await sleep(2000);
    }
    return { ok: false, message: "已停止", videos: [] };
  }

  /** 自动模式开跑前核对：本片要用的素材，是不是都能上传（有句柄 / 已上传 / 服务器 input 里已有） */
  async function missingAssetEntries() {
    const codes = new Set();
    const ids = new Set();
    const files = new Set();
    for (const unit of state.doc.units) {
      (unit.assets || []).forEach((code) => codes.add(canonicalCode(code)));
      // 14 挂图清单按清单挂图：清单里的编号 / 文件名也算本片要用的素材
      (manifestPictures(unit) || []).forEach((pic) => {
        if (pic.assetId) codes.add(canonicalCode(pic.assetId));
        if (pic.file) {
          const file = String(pic.file).replace(/\\/g, "/").toLowerCase();
          files.add(file);
          // 关键帧 file 可能带子目录（plates/KF_xxx.png），素材库条目名只有 basename
          files.add(file.split("/").pop());
        }
      });
      // 六段式单元包的参考音频写在「音色绑定」里（V-01），也算本片要用的素材
      (unit.audioRefs || []).forEach((ref) => {
        if (ref.code) codes.add(canonicalCode(ref.code));
      });
      ids.add(unit.id);
    }
    // 参考音频按说话人名对（新包没有 V-xx 编号）：这些文件也要能上传
    const audioPicks = new Set();
    state.doc.units.forEach((unit) => unitAudioPicks(unit).forEach((pick) => audioPicks.add(pick.entry)));
    const candidates = libraryFiles().filter((entry) => {
      if (!(entry.image || entry.audio)) return false;
      if (entry.uploadedName || fileHandles.has(entry.path)) return false;
      if (audioPicks.has(entry)) return true;
      const byCode = (entry.codes || []).some((code) => codes.has(canonicalCode(code)));
      const byUnit = (entry.units || []).some((id) => ids.has(id));
      const byFile = files.has(String(entry.name || "").toLowerCase());
      return byCode || byUnit || byFile;
    });
    const missing = [];
    let adopted = 0;
    for (const entry of candidates) {
      if (!(entry.image && settings().cutout) && (await inputFileExists(entry.name))) {
        entry.uploadedName = entry.name;
        adopted += 1;
        continue;
      }
      missing.push(entry);
    }
    if (adopted) {
      saveLibraryStore();
      persist();
      logLine(`素材核对：服务器 input 里已有 ${adopted} 个文件，直接沿用，不用重传`);
    }
    return missing;
  }

  /** 14 挂图清单里对不上素材库的图：按文件聚合（同一个文件会被很多段引用，不能按图位计数） */
  function missingManifestPictures(units) {
    const counts = new Map();
    (units || []).forEach((unit) => {
      const pictures = manifestPictures(unit);
      if (!pictures) return;
      pictures.forEach((pic) => {
        // 关键帧（kind=关键帧）由 prepareKeyframes 自动从上一段成片抽帧，不算素材库缺件；
        // 抽帧失败会在预检 / 应用该段时单独报错，不能在这里被当成缺素材拦住
        if (pic && pic.kind === KEYFRAME_KIND) return;
        if (entryForPicture(pic)) return;
        const file = pic.file || pic.name || pic.assetId;
        const item = counts.get(file) || { file, count: 0, units: [] };
        item.count += 1;
        if (item.units.length < 3 && !item.units.includes(unit.id)) item.units.push(unit.id);
        counts.set(file, item);
      });
    });
    return [...counts.values()].sort((a, b) => b.count - a.count);
  }

  /** 提交前回读：当前单元按清单该挂的图，和画布上的参考位逐位比对 */
  async function verifyCurrentPictures(unit) {
    const hasSlots = referenceImageSlots(app).length > 0;
    if (!hasSlots) {
      const plan = state.attach ? unitPicturePicks(unit) : null;
      if (!plan || plan.blocked) return [];
      return verifyUnitKeyframes(unit, plan.picks || []);
    }
    const plan = unitPicturePicks(unit);
    if (plan.blocked) return [plan.blocked];
    if (plan.missing.length) {
      return plan.missing.map((item) => `第 ${item.picture} 张缺图 ${item.file || item.code}`);
    }
    const keyframeProblem = keyframePlanProblem(unit, plan.picks);
    if (keyframeProblem) return [keyframeProblem];
    const extra = continuityExtraFor(unit, plan.picks);
    const picks = extra && plan.picks.length < 9 ? [...plan.picks, extra] : plan.picks;
    const problems = await verifyReferenceSlots(picks);
    return problems.concat(verifyUnitKeyframes(unit, plan.picks));
  }

  async function runAuto() {
    if (!state.doc || !state.doc.units.length) {
      if (el.auto) el.auto.checked = false;
      toast("先导入分镜文档，再开自动模式", "err");
      return;
    }
    if (autoRunning) return;
    // 要往 Ref2V 参考位挂图就必须带 14：缺清单时图位只能猜，不能批量跑
    if (!state.attach && referenceImageSlots(app).length) {
      const reason =
        "自动模式未开始：缺 14-挂图清单.json，参考位无法逐位校验。请把 14 和 13（或 05）一起多选导入（手动单镜仍可应用，但会标「未校验」）。";
      if (el.auto) el.auto.checked = false;
      setAutoStatus(reason);
      logLine(reason, "err");
      toast("缺 14-挂图清单.json：全自动不可用，请整包导入", "err");
      return;
    }
    // 13 与 14 对不上（混包 / 错位）：整批都不许跑
    if (state.attach && state.attachIssues && state.attachIssues.length) {
      const reason = `自动模式未开始：13 与 14 不是同一包（${state.attachIssues
        .slice(0, 3)
        .join("；")}${state.attachIssues.length > 3 ? "…" : ""}）。整包重新导入 13 + 14。`;
      if (el.auto) el.auto.checked = false;
      setAutoStatus(reason);
      logLine(reason, "err");
      toast("13 与 14 不是同一包，已阻止全自动", "err");
      return;
    }
    const scope = autoScope();
    // 关键帧锚点缺图：开跑前统一让后端 ffmpeg 从上一段成片抽帧。
    // 上一段也在本次队列里的单元延后到应用该段时再抽（届时有刚生成的新成片）。
    const preparedFrames = await prepareKeyframesForUnits(scope.units, { deferDependent: true });
    if (preparedFrames.failures.length) {
      const reason = `自动模式未开始：关键帧锚点准备失败（${preparedFrames.failures
        .slice(0, 2)
        .join("；")}${preparedFrames.failures.length > 2 ? "…" : ""}）。先跑上一段成片或补齐关键帧素材。`;
      if (el.auto) el.auto.checked = false;
      setAutoStatus(reason);
      logLine(reason, "err");
      toast("关键帧锚点准备失败，已阻止全自动", "err");
      return;
    }
    if (preparedFrames.deferred && preparedFrames.deferred.length) {
      const who = preparedFrames.deferred.slice(0, 6).join("、");
      logLine(
        `关键帧锚点延后抽取：${who}${preparedFrames.deferred.length > 6 ? "…" : ""} 的上一段会在本次自动里先生成，轮到该段应用时再抽帧`,
        "info"
      );
    }
    // 清单里没有这一单元 / 这一单元结构有错：开跑前先点出来
    const blocked = [];
    scope.units.forEach((unit) => {
      const plan = unitPicturePicks(unit);
      if (plan.blocked) blocked.push(`${unit.id}：${plan.blocked}`);
    });
    if (blocked.length) {
      const reason = `自动模式未开始：${blocked.length} 个单元在 14 清单里挂不上（${blocked.slice(0, 2).join("；")}${
        blocked.length > 2 ? "…" : ""
      }）。修好清单或取消勾选这些单元再跑。`;
      if (el.auto) el.auto.checked = false;
      setAutoStatus(reason);
      logLine(reason, "err");
      toast("14 清单与文本对不上，已阻止全自动", "err");
      return;
    }
    // 14 挂图清单里有对不上的图：开了也挂不全，先停
    const holes = missingManifestPictures(scope.units);
    if (holes.length) {
      const slots = holes.reduce((sum, item) => sum + item.count, 0);
      const head = holes
        .slice(0, 4)
        .map((item) => `${item.file}（${item.count} 处）`)
        .join("、");
      const reason = `自动模式未开始：${holes.length} 个素材文件在素材库里找不到，影响 ${slots} 个图位（${head}${
        holes.length > 4 ? "…" : ""
      }）。补齐素材、重新点「素材库」后再开。`;
      if (el.auto) el.auto.checked = false;
      setAutoStatus(reason);
      logLine(reason, "err");
      toast(`14 挂图清单还缺 ${holes.length} 个素材文件，先补齐`, "err");
      return;
    }
    // 关键帧锚点参数（frameIdx 越界 / 超过 3 个槽位）不对的单元先点出来，避免跑到一半才停
    const keyframeBlocked = [];
    scope.units.forEach((unit) => {
      const plan = unitPicturePicks(unit);
      if (plan.blocked || plan.missing.length) return;
      const issue = keyframePlanProblem(unit, plan.picks);
      if (issue) keyframeBlocked.push(`${unit.id}：${issue}`);
    });
    if (keyframeBlocked.length) {
      const reason = `自动模式未开始：${keyframeBlocked.length} 个单元的关键帧锚点校验不过（${keyframeBlocked
        .slice(0, 2)
        .join("；")}${keyframeBlocked.length > 2 ? "…" : ""}）。修好 14 清单 / 画布槽位后再跑。`;
      if (el.auto) el.auto.checked = false;
      setAutoStatus(reason);
      logLine(reason, "err");
      toast("关键帧锚点校验不过，已阻止全自动", "err");
      return;
    }
    // 素材拿不到就开跑，第一镜必定写入失败，先把原因说清楚
    const missing = await missingAssetEntries();
    if (missing.length) {
      const names = missing.slice(0, 3).map((entry) => entry.name).join("、");
      const reason = `自动模式未开始：${missing.length} 个素材文件不在本次会话（${names}${
        missing.length > 3 ? "…" : ""
      }）。点顶部「素材库」重新选一次文件夹，再开自动模式。`;
      if (el.auto) el.auto.checked = false;
      setAutoStatus(reason);
      logLine(reason, "err");
      toast(`还有 ${missing.length} 个素材没进 ComfyUI：重新点「素材库」选文件夹后再开自动模式`, "err");
      return;
    }
    autoRunning = true;
    activeAutoRun = true;
    autoStopRequested = false;
    applying = true;
    el.next.disabled = true;
    if (el.auto) el.auto.checked = true;
    logLine(
      `自动模式开始：共 ${state.doc.units.length} 镜，勾选 ${scope.units.length} 镜，${
        state.draftBase ? `草稿档（${draftStepsValue()} 步）` : "成片档"
      }`
    );
    let done = 0;
    let lostRetries = 0;
    const memAtStart = await serverMemory();
    if (memAtStart) {
      logLine(
        `服务器内存：RAM 剩 ${memAtStart.ramFree.toFixed(1)}GB，显存 剩 ${memAtStart.vramFree.toFixed(1)}/${memAtStart.vramTotal.toFixed(1)}GB`,
        "info"
      );
    }
    try {
      while (!autoStopRequested) {
        const unit = nextAutoUnit();
        if (!unit) {
          setAutoStatus(`全部完成：本次跑了 ${done} 镜`);
          toast(`自动模式完成：本次生成 ${done} 镜`, "ok");
          break;
        }
        setAutoStatus(`第 ${done + 1} 镜：${unit.id} 写入中…`);
        const result = await applyUnitCore(unit);
        if (!result.ok) {
          const reason = String(result.detail || "").trim() || "原因未知，看浏览器控制台";
          setCardMessage(unit, reason, "err");
          setAutoStatus(`停在 ${unit.id}：${reason}`);
          logLine(`${unit.id} 写入失败：${reason}`, "err");
          toast(`${unit.id} 写入失败：${reason.slice(0, 140)}`, "err");
          break;
        }
        setCardMessage(unit, result.detail, "ok");
        const card = el.list.querySelector(`[data-id="${unit.id}"]`);
        if (card) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
        if (autoStopRequested) break;
        // 提交前回读参考位：和挂图清单不一致就不排队（不许带着上一镜的图去生成）
        const pictureProblems = await verifyCurrentPictures(unit);
        if (pictureProblems.length) {
          const reason = `参考位回读不一致：${pictureProblems.slice(0, 3).join("；")}`;
          setCardMessage(unit, reason, "err");
          setAutoStatus(`停在 ${unit.id}：${reason}`);
          logLine(`${unit.id} ${reason}，已中止排队`, "err");
          toast(`${unit.id} 参考位不对，已中止排队`, "err");
          break;
        }
        setAutoStatus(`第 ${done + 1} 镜：${unit.id} 已排队，等待生成…`);
        let queued = await queueCurrentGraph();
        if (!queued.ok && /invalid video file|video.*not in list|not in list.*video/i.test(queued.message)) {
          // 上一镜视频在服务器上不可用：断开视频位、去掉提示词里的 <Video 1>，再排一次
          clearVideoSlotsFrom(app, 0);
          lastVideoBound = null;
          applyPromptToUnit(unit);
          logLine(`${unit.id} 参考视频不可用，已断开并重排：${queued.message}`, "warn");
          console.warn(`[分镜面板] ${unit.id} 参考视频不可用，已断开并重排：${queued.message}`);
          queued = await queueCurrentGraph();
        }
        if (!queued.ok && isTransientError(queued.message) && !autoStopRequested) {
          // 502/503/504 多半是 ComfyUI 正在重启或网关抖动：等它恢复再排一次，别整批停在这
          for (let attempt = 1; attempt <= 3 && !autoStopRequested; attempt += 1) {
            const waitMs = attempt * 15000;
            setAutoStatus(
              `ComfyUI 暂时不可用（${queued.message}），${Math.round(waitMs / 1000)} 秒后重试（${attempt}/3）…`
            );
            logLine(`${unit.id} 排队遇到 ${queued.message}，等待服务器恢复后重试（${attempt}/3）`, "warn");
            await sleep(waitMs);
            if (autoStopRequested) break;
            if (!(await waitForServer())) {
              logLine("ComfyUI 超过 2 分钟没有恢复，自动模式停止", "err");
              break;
            }
            queued = await queueCurrentGraph();
            if (queued.ok || !isTransientError(queued.message)) break;
          }
          if (queued.ok) logLine(`${unit.id} 重试排队成功：${queued.promptId}`, "ok");
        }
        if (!queued.ok) {
          if (autoStopRequested) break;
          setAutoStatus(`排队失败：${queued.message}`);
          toast(`排队失败：${queued.message}`, "err");
          logLine(`${unit.id} 排队失败：${queued.message}`, "err");
          break;
        }
        logLine(`${unit.id} 已排队：${queued.promptId}`);
        const finished = await waitForPrompt(queued.promptId);
        if (!finished.ok) {
          // ComfyUI 重启会把队列丢掉：等它起来、重新应用这一镜再排一次
          if (finished.lost && !autoStopRequested && lostRetries < 2) {
            lostRetries += 1;
            logLine(`${unit.id} 任务丢失（ComfyUI 可能重启过），恢复后重新排队（${lostRetries}/2）`, "warn");
            setAutoStatus(`任务丢失，等待 ComfyUI 恢复（${lostRetries}/2）…`);
            if (await waitForServer()) continue;
          }
          if (!autoStopRequested) {
            setAutoStatus(`${unit.id} 生成失败：${finished.message}`);
            toast(`${unit.id} 生成失败，自动模式已停止`, "err");
            logLine(`${unit.id} 生成失败：${finished.message}`, "err");
          }
          break;
        }
        // 记下这一镜的输出视频：下一镜会把它接到 ref_videos（<Video 1>）
        if (findH3PlanNode(app)) {
          // H3 计划链式工作流：一次排队会跑完全部分段，成片按 shotId 回填，
          // 不把最后合成的总片记到当前这一镜名下
          await syncVideosFromOutputs({ silent: true, allowChain: true });
        } else if (finished.videos && finished.videos.length) {
          // 记下生成时的帧数：段头后来改过长度时，接续前能提示先重跑上一段；
          // 新出片会作废下游续接段，避免前后动作断层
          recordShot(unit.id, { ...finished.videos[0], frames: Number(unit.frames) || 0, at: Date.now() });
        } else {
          delete state.shots[unit.id];
          delete state.videos[unit.id];
        }
        // 重跑的不合格镜出了新片：回到「待检」，等人工再验一遍
        if (state.verdict[unit.id] === "fail") delete state.verdict[unit.id];
        // 生成成功就把这一镜在总清单里取消勾选，表示本批已处理
        state.selected[unit.id] = false;
        persist();
        renderOverview();
        renderProgress();
        // 生成成功才算这一镜完成，避免中途停止时把没出片的镜标成已完成
        markApplied(unit, true);
        advancePlanAfterApply();
        setCardMessage(unit, `${result.detail}；已生成`, "ok");
        done += 1;
        lostRetries = 0;
        logLine(
          `${unit.id} 完成（本次第 ${done} 镜），输出视频 ${
            finished.videos ? finished.videos.length : 0
          } 个`,
          "ok"
        );
        console.info(
          `[分镜面板] ${unit.id} 完成（本次第 ${done} 镜），输出视频 ${finished.videos ? finished.videos.length : 0} 个`
        );
        setAutoStatus(`已完成 ${done} 镜，准备下一镜…`);
        // 逐段跑长片时服务器会攒下每一镜的图片/视频张量：每段结束释放一次（不卸载模型，代价很小）
        await releaseServerMemory();
        const mem = await serverMemory();
        if (mem) {
          if (mem.ramFree < 1.5 || (mem.vramTotal > 0 && mem.vramFree < 1)) {
            logLine(
              `服务器内存偏低：RAM 剩 ${mem.ramFree.toFixed(1)}GB、显存 剩 ${mem.vramFree.toFixed(1)}GB，已释放缓存；继续下降就重启 ComfyUI 再续跑`,
              "warn"
            );
          } else if (done % 6 === 0) {
            logLine(
              `已跑 ${done} 段，服务器 RAM 剩 ${mem.ramFree.toFixed(1)}GB、显存 剩 ${mem.vramFree.toFixed(1)}/${
                mem.vramTotal.toFixed(1)
              }GB`,
              "info"
            );
          }
        }
        await sleep(800);
      }
    } catch (error) {
      // 任何没兜住的异常都要说出来，不能悄悄停
      const reason = error && error.message ? error.message : String(error);
      console.error("[分镜面板] 自动模式异常", error);
      setAutoStatus(`自动模式异常停止：${reason}`);
      toast(`自动模式异常停止：${reason}`, "err");
    } finally {
      autoRunning = false;
      activeAutoRun = false;
      applying = false;
      if (el.next) el.next.disabled = false;
      if (el.auto) el.auto.checked = false;
      if (autoStopRequested) setAutoStatus(`已停止（完成 ${done} 镜）`);
      // 跑完把卡片重画一遍：重跑过的镜要从「不合格」回到「待检」
      renderList();
      renderOverview();
      refreshReady();
      // 收尾再扫一次输出目录：个别执行结果没被监听抓到的成片也能补回总清单
      syncVideosFromOutputs({ silent: true, allowChain: true }).catch(() => {});
    }
  }

  /** 右上角更新按钮：让后端在插件目录里 git pull，前端按改动决定刷新还是提示重启 */
  async function runPanelUpdate() {
    const button = el.update;
    if (button && button.disabled) return;
    if (button) {
      button.disabled = true;
      button.textContent = "…";
    }
    try {
      const response = await api.fetchApi("/storyboard/update/apply", { method: "POST" });
      if (response.status === 404) {
        toast("更新接口不可用：后端没加载，或者是 zip 安装", "err");
        return;
      }
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        toast("更新失败：接口返回异常", "err");
        return;
      }
      if (!data.ok) {
        toast(`更新失败：${data.message || "未知原因"}`, "err");
        return;
      }
      if (Array.isArray(data.changed) && data.changed.length) {
        if (data.restart) {
          toast(`已更新 ${data.before} → ${data.after}；改了后端代码，请重启 ComfyUI`, "ok");
        } else {
          toast(`已更新 ${data.before} → ${data.after}，正在刷新…`, "ok");
          setTimeout(() => location.reload(), 1200);
        }
      } else {
        toast(data.message || "已是最新版本", "ok");
      }
    } catch (error) {
      toast("更新失败：连不上 ComfyUI", "err");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = "⟳";
      }
    }
  }

  function importRaw(text, sourceName) {
    if (!text || !text.trim()) {
      toast("内容为空，没有可解析的分镜", "err");
      return;
    }
    if (/PK\u0003\u0004/.test(text.slice(0, 8)) || text.slice(0, 4000).includes("word/document.xml")) {
      toast("这看起来是 Word 文件：请在 Word 里另存为 .md 或 .txt 再导入", "err");
      return;
    }
    state.raw = text;
    state.doc = parseAnyStoryboard(text);
    // 提示词包自带全局负向（对应 05-负向提示词.txt），直接采用；是否写进节点仍看「同步负向」开关
    if (state.doc.negativePrompt && state.doc.negativePrompt !== settings().negative) {
      settings().negative = state.doc.negativePrompt;
      if (el.negative) el.negative.value = settings().negative;
      logLine("已采用提示词包的全局负向提示词", "ok");
    }
    state.applied = {};
    state.stale = {};
    state.fingerprint = {};
    // 换了一份文档，上一份按镜号补的素材编号作废
    state.assetExtra = {};
    // 上一包的 14 挂图清单（段 / 镜号）也不再适用：整包导入时下面会重新读
    state.attach = null;
    state.attachIssues = [];
    state.unverified = {};
    // 新文档导入后总清单全部重新勾选
    state.selected = {};
    const docIds = new Set(state.doc.units.map((unit) => unit.id));
    // 旧成片名留着给列表面板回看；接续用的 shots 清空，避免拿上一批的片接本批
    state.videos = Object.fromEntries(
      Object.entries(state.videos || {}).filter(([id]) => docIds.has(id))
    );
    state.shots = {};
    state.continuity = {};
    state.fight = {};
    state.autoNote = "";
    // 验收结论跨导入保留（方便看哪些镜要重做）；新包里没有的镜号丢掉
    state.verdict = Object.fromEntries(
      Object.entries(state.verdict || {}).filter(([id]) => docIds.has(id))
    );
    const failedCount = Object.values(state.verdict).filter((value) => value === "fail").length;
    if (failedCount) logLine(`导入完成：列表里有 ${failedCount} 镜标了不合格（仅标记，不影响自动模式）`, "warn");
    // 新分镜：旧的首帧选择和自定义标签都属于上一批素材，清掉避免串用
    const docCodes = new Set();
    state.doc.units.forEach((unit) => (unit.assets || []).forEach((code) => docCodes.add(code)));
    state.images = {};
    state.tags = Object.fromEntries(
      Object.entries(state.tags || {}).filter(([code]) => docCodes.has(code))
    );
    state.search = "";
    state.filterScene = "all";
    state.renderLimit = 80;
    el.search.value = "";
    el.text.value = text;
    persist();
    renderAll();
    refreshReady();
    // 解析分镜后，把参考图规则写进 Plan 的共享提示词
    ensurePlanRulePrefix();
    el.guide.open = false;
    const stats = summarize(state.doc);
    if (!stats.total) {
      toast("已读入文件，但没找到镜号标题：看列表里的格式说明", "err");
    } else {
      // 导演口径：每卡都要有「保留」行，漏了等于把服装/道具交给模型自由发挥。
      // 提示词包没有这一行（用主体当连续性约束），只在 Markdown 手册里检查。
      const missing =
        state.doc.source === "pack"
          ? []
          : state.doc.units.filter((unit) => !String(unit.retention || "").trim());
      const tail = missing.length
        ? `；${missing.length} 镜缺「保留」：${missing.slice(0, 5).map((unit) => unit.id).join("、")}${missing.length > 5 ? "…" : ""}`
        : "";
      const warnings = Array.isArray(state.doc.warnings) ? state.doc.warnings : [];
      // 交付自检不是导入失败：黄色的 warn，别用红色 err 吓人
      warnings.forEach((warning) => logLine(warning, "warn"));
      // H3 单次只生成 4—15 秒：单元超过 15 秒会链式往下跑，容易超时；分段投喂版按段切好了
      const longUnits = state.doc.units.filter((unit) => Number(unit.duration) > 15.01);
      if (longUnits.length) {
        const list = longUnits
          .slice(0, 3)
          .map((unit) => `${unit.id} ${Number(unit.duration).toFixed(0)} 秒`)
          .join("、");
        logLine(
          `有 ${longUnits.length} 个单元超过 H3 单次 15 秒上限（${list}${
            longUnits.length > 3 ? "…" : ""
          }）：会链式生成、容易超时；优先导入 13-分段投喂_结构化成片提示词.md，按段逐段生成`,
          "warn"
        );
      }
      const warnTail = warnings.length ? `；${warnings[0]}` : "";
      toast(
        `已解析 ${stats.scenes} 场 / ${stats.total} 个单元${sourceName ? "：" + sourceName : ""}${tail}${warnTail}`,
        missing.length || warnings.length ? "warn" : "ok"
      );
    }
    // 导入完成后按输出前缀把已经生成好的成片补回总清单
    syncVideosFromOutputs({ silent: true }).catch(() => {});
  }

  async function importFile(file) {
    if (!file) return;
    if (/\.(docx?|pdf|pptx?|xlsx?)$/i.test(file.name)) {
      toast("这是 Word / PDF / 表格文件：请先另存为 .md 或 .txt 再导入", "err");
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      toast("文件太大（>4MB），请确认是分镜手册", "err");
      return;
    }
    try {
      const text = await file.text();
      const kind = packKindOf(file.name, text);
      if (PACK_KIND_HINT[kind]) {
        toast(PACK_KIND_HINT[kind], "info");
        return;
      }
      importRaw(text, file.name);
    } catch (error) {
      toast("读取文件失败：" + error.message, "err");
    }
  }

  // 提示词包里的三类镜表 + 几张附表，按内容认；文件名前缀作兜底（00~14 是出包端固定编号）
  const PACK_KIND_LABEL = { segments: "13 分段投喂", units: "12 单元稿", json: "09 JSON", csv: "07 CSV", txt: "05 TXT", shots: "01 分镜", assets: "03 素材", frames: "02 首尾帧", voicedlg: "04 声音与对白", manifest: "13 段清单", bindings: "挂图清单", attach: "14 挂图清单" };
  const PACK_FILE_KIND = {
    "00": "doc",
    "01": "shots",
    "02": "frames",
    "03": "assets",
    "04": "voicedlg",
    "05": "txt",
    "06": "negative",
    "07": "csv",
    "08": "discussion",
    "09": "json",
    "10": "frames",
    "12": "units",
    "14": "attach",
  };
  // 附表单独导入时只提示用途，不报「没找到镜号」
  const PACK_KIND_HINT = {
    assets: "03 是素材表：请和 09 / 12 一起多选导入，用来补素材名称",
    frames: "02 是首尾帧表：首尾帧已随 09 / 12 进卡，不用单独导入",
    negative: "06 是负向提示词：请导入 09 或 12，负向会一并读入",
    doc: "00 是项目说明，不含分镜",
    discussion: "08 是讨论记录，不含分镜",
    voicedlg: "04 是声音与对白表：请和 09 / 12 / 13 一起多选导入，台词会按镜号并进对应卡",
    voice: "这是音色清单：音色已写在单元提示词的「音色绑定」行，不用单独导入",
    manifest: "13 段清单只用来核对段数 / 时长，不参与导入；请导入 13-分段投喂_结构化成片提示词.md",
    bindings: "挂图清单用来把段内图位对到素材编号，会和 13 一起自动读入（名单里的「缺」要先补素材）",
    attach: "14 是挂图清单 JSON：请和 13（或 05）一起多选导入，面板按它逐位挂图",
    aux: "v10 的辅助文件（素材清单 / 场景坐标 / 段数据 / 关键帧清单）不参与导入",
    contract: "13 解析契约是给解析端的说明书（里面有段头示例），不含成片分镜，不用导入",
  };

  // ---------- 压缩包 ----------
  /** zip 里的文件名可能是 UTF-8，也可能是本地编码（中文 Windows 常见 GBK） */
  function decodeZipName(bytes, utf8Flag) {
    const attempt = (encoding) => new TextDecoder(encoding, { fatal: true }).decode(bytes);
    if (!utf8Flag) {
      try {
        return attempt("gbk");
      } catch (error) {
        /* 不是 GBK 就按 UTF-8 试 */
      }
    }
    try {
      return attempt("utf-8");
    } catch (error) {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("当前浏览器不支持解压，请解压后选文件夹");
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  const ZIP_TEXT_RE = /\.(md|markdown|txt|csv|json)$/i;
  const ZIP_MEDIA_RE = /\.(png|jpe?g|webp|bmp|tiff?|mp3|wav|flac|m4a|ogg|opus|aac|aiff?)$/i;
  // 交付包里的 素材图/ 和 素材音频/ 才是要进素材库的图 / 音色；预演、坐标卡是过程稿，不进素材库
  const PACK_MEDIA_SKIP_RE = /(^|\/)(预演|坐标卡|__MACOSX)(\/|$)/;
  const ZIP_MEDIA_MIME = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    bmp: "image/bmp",
    tif: "image/tiff",
    tiff: "image/tiff",
    wav: "audio/wav",
    mp3: "audio/mpeg",
    flac: "audio/flac",
    m4a: "audio/mp4",
    ogg: "audio/ogg",
    opus: "audio/ogg",
    aac: "audio/aac",
    aif: "audio/aiff",
    aiff: "audio/aiff",
  };

  /** 解压缩包：文本镜表（和 File 一样能 .text()）+ 素材文件（图片 / 音频，可直接进素材库） */
  async function unzipPack(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const view = new DataView(buf.buffer);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i -= 1) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("不是有效的 zip 文件");
    const count = view.getUint16(eocd + 10, true);
    let ptr = view.getUint32(eocd + 16, true);
    const texts = [];
    const media = [];
    for (let index = 0; index < count; index += 1) {
      if (ptr + 46 > buf.length || view.getUint32(ptr, true) !== 0x02014b50) break;
      const flags = view.getUint16(ptr + 8, true);
      const method = view.getUint16(ptr + 10, true);
      const compSize = view.getUint32(ptr + 20, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localOff = view.getUint32(ptr + 42, true);
      const name = decodeZipName(buf.subarray(ptr + 46, ptr + 46 + nameLen), !!(flags & 0x800)).replace(/\\/g, "/");
      ptr += 46 + nameLen + extraLen + commentLen;
      // 目录、macOS 附属文件、非文本非素材都跳过
      if (/\/$/.test(name) || /(^|\/)__MACOSX\//.test(name) || /(^|\/)\._/.test(name)) continue;
      const isText = ZIP_TEXT_RE.test(name);
      const isMedia = !isText && ZIP_MEDIA_RE.test(name) && !PACK_MEDIA_SKIP_RE.test(name);
      if (!isText && !isMedia) continue;
      if (view.getUint32(localOff, true) !== 0x04034b50) continue;
      const localNameLen = view.getUint16(localOff + 26, true);
      const localExtraLen = view.getUint16(localOff + 28, true);
      const start = localOff + 30 + localNameLen + localExtraLen;
      const data = buf.subarray(start, start + compSize);
      let raw = data;
      if (method === 8) {
        raw = await inflateRaw(data);
      } else if (method !== 0) {
        continue;
      }
      const baseName = name.split("/").pop();
      if (isMedia) {
        // 图片：只收带素材编号 / 首尾帧镜号 / 关键帧命名的；六格网格模板等过程图不进素材库
        if (/\.(png|jpe?g|webp|bmp|tiff?)$/i.test(baseName)) {
          const useful =
            extractAssetCodes(baseName).length > 0 ||
            /^KF[-_]/i.test(baseName) ||
            !!parseFrameName(baseName);
          if (!useful) continue;
        }
        const ext = (baseName.match(/\.([^.]+)$/) || [])[1] || "";
        const type = ZIP_MEDIA_MIME[String(ext).toLowerCase()] || "";
        const outFile = new File([raw], baseName, type ? { type } : undefined);
        // webkitRelativePath 是只读的，解压路径记在 _sbPath 上（素材库按它保留 素材图/素材音频 目录）
        try {
          outFile._sbPath = name;
        } catch (error) {
          /* 只读环境忽略，退回按文件名 */
        }
        media.push(outFile);
        continue;
      }
      const text = new TextDecoder("utf-8").decode(raw).replace(/^\uFEFF/, "");
      texts.push({
        name: baseName,
        path: name,
        size: text.length,
        text: async () => text,
      });
    }
    return { texts, media };
  }

  /** 拖文件夹进来时递归取里面的文件 */
  function entryFiles(entry, out) {
    return new Promise((resolve) => {
      if (!entry) return resolve();
      if (entry.isFile) {
        entry.file(
          (file) => {
            out.push(file);
            resolve();
          },
          () => resolve()
        );
        return;
      }
      if (!entry.isDirectory) return resolve();
      const reader = entry.createReader();
      const readBatch = () => {
        reader.readEntries(async (batch) => {
          if (!batch.length) return resolve();
          for (const child of batch) await entryFiles(child, out);
          readBatch();
        }, () => resolve());
      };
      readBatch();
    });
  }

  function packKindOf(name, text) {
    const lower = String(name || "").toLowerCase();
    const whole = String(text || "");
    const head = whole.slice(0, 6000);
    const prefix = (String(name || "").match(/^(\d{2})[-_. ]/) || [])[1];
    // 项目说明 / 讨论记录会整段引用单元稿与段头（86 个单元头 + 86 个 subject_definitions），
    // 正文特征不可靠，这两类先按编号定死
    if (prefix === "00" || prefix === "08") return PACK_FILE_KIND[prefix];
    // 13 投喂稿（13b-H3投喂版 / 13-分段投喂…）按文件名先认：01 定稿正文也可能是六段式分段稿，
    // 不能让它按段头被认成 13 抢走主源（否则整包导入会拿 01 去和 14 对照，误报「13 与 14 不是同一包」）
    const baseName = String(name || "").replace(/\.[^.]+$/, "");
    if (/^13(?:b)?[-_. ]/i.test(baseName) || /投喂版/.test(baseName)) return "segments";
    // 01 是 01-分镜提示词（定稿正文），只作兜底主源（shots 排在最后），不参与 13 分段投喂的竞争
    if (prefix === "01") return "shots";
    // 14 是出包端生成的挂图清单 JSON：按 kind 字段认，前缀作兜底
    if (prefix === "14" || /["']kind["']\s*:\s*["']attach_manifest["']/i.test(head)) return "attach";
    // 先按正文认：出包端的编号含义会变（有的包里 04 是声音对白表，不是 04 镜表），
    // 只按前缀判会把附表当主源，整包解析出 0 镜
    // 解析契约是写给解析端的说明书，里面有段头 / 字段名的示例，不能被当成正文
    if (/分段投喂解析契约|解析契约/.test(head)) return "contract";
    // 新包的 13 前面是一万多字的投喂说明，段头落在 6000 字之外，所以这两条扫全文；
    // 段头 + subject_definitions 必须同时出现，对照说明不会被误判
    if (/^#{2,4}\s+段\s*\d{1,3}\s*[·・]\s*镜头/m.test(whole) && /^subject_definitions:/m.test(whole)) return "segments";
    if (/^#{2,4}\s+(?:U\d{3}|镜\s*\d{3})\s*[·・]\s*镜头/m.test(whole) && /^subject_definitions:/m.test(whole)) return "units";
    // v10 起新增的辅助文件：素材清单 / 场景坐标 / 段数据 / 关键帧清单，都不当 09 镜表用
    if (/^(?:asset_manifest|shots[-_]|scene[-_])/i.test(lower) || /关键帧清单/.test(String(name || ""))) return "aux";
    if (/\.json$/i.test(lower) || /^\uFEFF?\s*\{/.test(head)) return "json";
    if (/\.csv$/i.test(lower) || (/镜头号/.test(head.split(/\r?\n/, 1)[0] || "") && head.includes(","))) return "csv";
    if (/【镜头\s*\d+】/.test(head)) return "txt";
    if (/^##\s*三、逐句对白总表/m.test(head)) return "voicedlg";
    if (/^#{1,3}\s*声音素材清单/m.test(head)) return "voice";
    if (/^#{1,3}\s*(?:素材提示词|素材清单)/m.test(head) || /^###\s*(?:ST|S|C|P|E|R|T|G)-\d{2}\s*[·・]/m.test(head)) return "assets";
    if (/首帧提示词\s*[（(]/.test(head)) return "frames";
    if (/投喂段清单/.test(head)) return "manifest";
    if (/^#{1,3}\s*.*单元切分清单/m.test(head)) return "manifest";
    if (/^#{1,3}\s*挂图清单/m.test(head)) return "bindings";
    if (prefix && PACK_FILE_KIND[prefix]) return PACK_FILE_KIND[prefix];
    if (/^#{1,6}\s*镜头\s*\d+/m.test(head)) return "shots";
    return "";
  }

  /** 一个单元覆盖的全片镜头号：六段式单元用 shotNumbers / shotFrom..shotTo，单镜卡用 label 转数字 */
  function unitShotNumbers(unit) {
    if (Array.isArray(unit && unit.shotNumbers) && unit.shotNumbers.length) return unit.shotNumbers;
    if (unit.shotFrom != null && unit.shotTo != null) {
      const out = [];
      for (let no = unit.shotFrom; no <= unit.shotTo; no += 1) out.push(no);
      return out;
    }
    const no = parseInt(String(unit && unit.label), 10);
    return Number.isFinite(no) ? [no] : [];
  }

  /** 把 04 声音与对白表的台词按全片镜号并进 units 的「对白」栏（整句去重） */
  function mergeVoiceDialogue(units, pack) {
    if (!pack || !Array.isArray(pack.lines) || !pack.lines.length) return 0;
    const byShot = new Map();
    pack.lines.forEach((line) => {
      if (!byShot.has(line.shotNo)) byShot.set(line.shotNo, []);
      byShot.get(line.shotNo).push(line);
    });
    let added = 0;
    units.forEach((unit) => {
      const hit = [];
      unitShotNumbers(unit).forEach((no) => {
        if (byShot.has(no)) hit.push(...byShot.get(no));
      });
      if (!hit.length) return;
      const existing = new Set(
        String(unit.audio || "")
          .split(/[；;]/)
          .map((s) => s.trim())
          .filter(Boolean)
      );
      const spoken = hit.map((line) => `${line.character}：「${line.text}」`);
      const fresh = spoken.filter((s) => !existing.has(s));
      if (!fresh.length) return;
      unit.audio = [String(unit.audio || "").trim(), ...fresh].filter(Boolean).join("；");
      added += fresh.length;
    });
    return added;
  }

  /** 13 段清单对账：衔接列决定哪些段接上一段尾帧，镜数 / 素材 / 台词列用来核对 */
  function applySegmentManifest(rows) {
    if (!Array.isArray(rows) || !rows.length || !state.doc) return 0;
    const byId = new Map(state.doc.units.map((unit) => [unit.id, unit]));
    const diffs = [];
    let applied = 0;
    rows.forEach((row) => {
      const unit = byId.get(`D${row.seg}`);
      if (!unit) return;
      unit.continuityFromPrev = /尾帧/.test(String(row.joint || ""));
      applied += 1;
      const shots = (unit.shotNumbers || []).length;
      // 素材数按「素材绑定」的 <Picture> 张数算，不用解析后的编号数（编号可能有个别没对上）
      const assets = (unit.assetBindings || []).length;
      const lines = (String((unit.sections && unit.sections.detailed_description) || "").match(/<d>/g) || []).length;
      if (row.shots && row.shots !== shots) diffs.push(`${unit.id} 镜数 ${row.shots}≠${shots}`);
      if (row.seconds && Math.abs(row.seconds - Number(unit.duration)) > 0.15) {
        diffs.push(`${unit.id} 时长 ${row.seconds}≠${unit.duration}`);
      }
      if (row.frames && unit.nominalFrames && row.frames !== unit.nominalFrames) {
        diffs.push(`${unit.id} 帧数 ${row.frames}≠${unit.nominalFrames}`);
      }
      if (row.assets && row.assets !== assets) diffs.push(`${unit.id} 素材 ${row.assets}≠${assets}`);
      if (row.lines && row.lines !== lines) diffs.push(`${unit.id} 台词 ${row.lines}≠${lines}`);
    });
    if (diffs.length) {
      logLine(`段清单对账不一致：${diffs.slice(0, 6).join("、")}${diffs.length > 6 ? "…" : ""}`, "warn");
    }
    return applied;
  }

  /** 挂图清单：段内 <Picture N> → 素材编号。出包端已经从 13 + 03 算好，优先于按名字猜 */
  function applyBindingManifest(rows) {
    if (!Array.isArray(rows) || !rows.length || !state.doc) return 0;
    const byId = new Map(state.doc.units.map((unit) => [unit.id, unit]));
    const grouped = new Map();
    rows.forEach((row) => {
      // 关键帧锚点只走 14 清单，不混进旧版挂图清单的素材绑定
      if (row.kind === "关键帧") return;
      if (!grouped.has(row.seg)) grouped.set(row.seg, []);
      grouped.get(row.seg).push(row);
    });
    let applied = 0;
    grouped.forEach((list, seg) => {
      const unit = byId.get(`D${seg}`);
      if (!unit) return;
      list.sort((a, b) => a.picture - b.picture);
      const binds = list.map((row) => ({
        picture: row.picture,
        code: row.code || "",
        name: row.name || "",
        label: row.name || "",
        kind: row.kind || "",
      }));
      const codes = [];
      binds.forEach((bind) => {
        if (bind.code && !codes.includes(bind.code)) codes.push(bind.code);
      });
      const before = (unit.assets || []).join(",");
      unit.assetBindings = binds;
      if (before !== codes.join(",")) {
        unit.assets = codes;
        applied += 1;
      }
    });
    return applied;
  }

  /** 14 挂图清单：出包端算好的「段 / 镜 → 图位 → 素材文件」，面板照表挂图，不再从中文行里猜 */
  function applyAttachManifest(text, fileName) {
    const manifest = parseAttachManifest(text);
    if (!manifest) {
      logLine(`${fileName || "14-挂图清单.json"} 读不出来：不是 attach_manifest JSON，挂图仍按素材编号找`, "err");
      return 0;
    }
    state.attach = manifest;
    // 13b ↔ 14 是不是同一包：段数 / 段镜头区间 / 段内图位顺序，任何一条不符都禁止按清单挂图
    const check = checkAttachAgainstDoc(state.doc, manifest);
    state.attachIssues = check.issues;
    // 清单到了，之前「缺 14 未校验」的标记全部作废
    state.unverified = {};
    // 清单里的「编号 → 名称」并进素材表：卡片和日志用中文名，孤儿图位也能反查
    if (state.doc) {
      const names = state.doc.assetNames || {};
      Object.entries(manifest.assets || {}).forEach(([code, info]) => {
        const label = (info && (info.name || info.file)) || "";
        if (!label) return;
        const old = names[code];
        if (!old || (!/[\u4e00-\u9fff]/.test(old) && /[\u4e00-\u9fff]/.test(label))) names[code] = label;
      });
      state.doc.assetNames = names;
    }
    const segs = Object.keys(manifest.segments || {}).length;
    const shots = Object.keys(manifest.shots || {}).length;
    const lists = Object.values(manifest.segments || {});
    const pics = (lists.length ? lists : Object.values(manifest.shots || {})).reduce((sum, list) => sum + list.length, 0);
    const who = [manifest.project, manifest.episode ? `第 ${manifest.episode} 集` : ""].filter(Boolean).join(" · ");
    logLine(
      `已读入 14 挂图清单${who ? `（${who}）` : ""}：${segs} 段 / ${shots} 镜 / ${pics} 张图（按清单顺序挂图，不再按素材编号猜）`,
      "ok"
    );
    if (state.attachIssues.length) {
      logLine(
        `13 与 14 对不上，已禁止按清单挂图（${state.attachIssues.length} 处）：${state.attachIssues
          .slice(0, 3)
          .join("；")}${state.attachIssues.length > 3 ? "…" : ""}`,
        "err"
      );
    } else if (state.doc && state.doc.units.length) {
      const uncovered = state.doc.units.filter((unit) => !manifestPictures(unit));
      if (uncovered.length) {
        logLine(
          `14 挂图清单里没有这些单元：${uncovered.slice(0, 6).map((unit) => unit.id).join("、")}${
            uncovered.length > 6 ? "…" : ""
          }；它们会退回按素材编号挂图`,
          "warn"
        );
      }
    }
    if (manifest.errors.length) {
      logLine(
        `14 清单有 ${manifest.errors.length} 处结构问题（对应段会拒绝挂图）：${manifest.errors.slice(0, 3).join("；")}`,
        "err"
      );
    }
    if (manifest.warnings.length) {
      logLine(
        `挂图清单提示：${manifest.warnings.slice(0, 3).join("；")}${manifest.warnings.length > 3 ? "…" : ""}`,
        "warn"
      );
    }
    if (manifest.missing && manifest.missing.length) {
      logLine(
        `14 挂图清单自报 ${manifest.missing.length} 张图在出包端 plates/ 里找不到（新交付包可能已放进 素材图/）：以素材库实际文件为准，真缺图时应用会报「第 N 张缺图」并中止`,
        "info"
      );
    }
    if (state.doc) renderList();
    persist();
    return segs || shots;
  }

  /** 14 挂图清单：本单元该挂哪几张图（数组顺序就是挂图顺序） */
  function manifestPictures(unit) {
    const attach = state.attach;
    if (!attach || !unit) return null;
    const seg = Number(unit.segment);
    if (Number.isFinite(seg) && seg > 0 && attach.segments) {
      const bySeg = attach.segments[String(seg)];
      if (bySeg && bySeg.length) return bySeg;
    }
    const shots = unitShotNumbers(unit);
    if (shots.length === 1 && attach.shots) {
      const byShot = attach.shots[String(Number(shots[0]))];
      if (byShot && byShot.length) return byShot;
    }
    return null;
  }

  /** 挂图清单里的一张图 → 素材库条目：清单写的文件名就是准的，只容忍扩展名差异 */
  function entryForPicture(pic) {
    return findPictureEntry(pic, libraryFiles());
  }

  /** 本单元要挂的图：有 14 清单就按清单，没有才退回「按素材编号在素材库里找」 */
  function unitPicturePicks(unit) {
    const attach = state.attach;
    if (!attach) {
      return {
        manifest: false,
        picks: unitReferenceCodes(unit).map((pick) => ({ ...pick })),
        missing: [],
        blocked: "",
      };
    }
    const pictures = manifestPictures(unit);
    if (!pictures) {
      // 文本里有这一段、清单里没有：文本 / 清单错位，不能拿别的段的图顶上
      const where = unit.segment
        ? `段 ${unit.segment}`
        : `镜 ${(unitShotNumbers(unit) || []).join("、") || unit.label || "?"}`;
      return { manifest: true, picks: [], missing: [], blocked: `14 清单里没有${where}（文本 / 清单错位）` };
    }
    const key = unit.segment
      ? String(Number(unit.segment))
      : String(Number((unitShotNumbers(unit) || [])[0] || 0));
    const broken = (attach.broken && attach.broken[key]) || "";
    if (broken) return { manifest: true, picks: [], missing: [], blocked: broken };
    const picks = [];
    const missing = [];
    pictures.forEach((pic) => {
      const entry = findPictureEntry(pic, libraryFiles());
      if (!entry) {
        missing.push({ picture: pic.index, file: pic.file || pic.name || "", code: pic.assetId || "" });
        return;
      }
      picks.push({
        code: pic.assetId || "",
        entry,
        picture: pic.index,
        name: pic.file || entry.name,
        sha1: pic.sha1 || "",
        // Ref2VA 关键帧锚点（普通图为空）
        kind: pic.kind || "",
        role: pic.role || "",
        shot: pic.shot || 0,
        source: pic.source || "",
        frameIdx: pic.frameIdx == null ? null : pic.frameIdx,
        timeSec: pic.timeSec == null ? null : pic.timeSec,
        guide: pic.guide || null,
      });
    });
    return { manifest: true, picks, missing, blocked: "" };
  }

  /** 09 是唯一事实来源：段时长对账；绑定角色不在该段 09 assetRefs 并集里时只提示（可能是画外仍在场） */
  function crossCheckWithShots(units, shots) {
    if (!Array.isArray(shots) || !shots.length || !state.doc || !state.doc.segmentContract) return;
    const byShot = new Map();
    shots.forEach((shot) => byShot.set(Number(shot && shot.shot), shot));
    const durationDiffs = [];
    const castHints = [];
    (units || []).forEach((unit) => {
      const union = new Set();
      let sum = 0;
      let missing = 0;
      unitShotNumbers(unit).forEach((no) => {
        const shot = byShot.get(no);
        if (!shot) {
          missing += 1;
          return;
        }
        const seconds = parseFloat(String(shot.duration || ""));
        if (Number.isFinite(seconds)) sum += seconds;
        (Array.isArray(shot.assetRefs) ? shot.assetRefs : []).forEach((code) => union.add(code));
      });
      if (missing) {
        durationDiffs.push(`${unit.id} 缺 ${missing} 镜`);
      } else if (Math.abs(sum - Number(unit.duration)) > 0.2) {
        durationDiffs.push(`${unit.id} ${unit.duration}≠${sum.toFixed(1)}`);
      }
      const offscreen = /off-screen/i.test(String((unit.sections && unit.sections.retention_analysis) || ""));
      const absent = (unit.assets || []).filter((code) => /^(S|R)-/.test(code) && !union.has(code));
      if (absent.length && !offscreen) castHints.push(`${unit.id} ${absent.join("/")}`);
    });
    if (durationDiffs.length) {
      logLine(
        `与 09 对账：${durationDiffs.length} 段时长不一致（${durationDiffs.slice(0, 5).join("、")}${
          durationDiffs.length > 5 ? "…" : ""
        }）`,
        "warn"
      );
    }
    if (castHints.length) {
      logLine(
        `提示：${castHints.length} 段绑了 09 该段 assetRefs 里没有的角色（${castHints.slice(0, 5).join("、")}${
          castHints.length > 5 ? "…" : ""
        }）；若为画外仍在场，请在 retention 标 off-screen`,
        "info"
      );
    }
  }

  /** 09 JSON 的 assets（编号 / 类型 / 名称）并进当前文档的「编号 → 名称」表 */
  function mergePackAssetNames(assets) {
    if (!Array.isArray(assets) || !assets.length || !state.doc) return 0;
    const names = state.doc.assetNames || (state.doc.assetNames = {});
    // 12 / 13 主源时，doc 里的名称是从绑定行猜的，09 的正式名称优先
    const authoritative = !!state.doc.structured;
    let added = 0;
    assets.forEach((item) => {
      const id = String((item && item.id) || "").trim();
      const name = String((item && item.name) || "").trim();
      if (!id || !name) return;
      if (names[id] === name) return;
      if (names[id] && !authoritative) return;
      names[id] = name;
      added += 1;
    });
    return added;
  }

  /** 12 单元稿常写「素材绑定：—（待素材表生成后回填）」，这里按镜号从 09 JSON 的 assetRefs 补齐 */
  function mergeShotAssets(units, shots) {
    if (!Array.isArray(shots) || !shots.length) return 0;
    const byShot = new Map();
    shots.forEach((shot) => {
      const no = Number(shot && shot.shot);
      const refs = (Array.isArray(shot && shot.assetRefs) ? shot.assetRefs : [])
        .map((code) => String(code || "").trim())
        .filter(Boolean);
      if (no && refs.length) byShot.set(no, refs);
    });
    if (!byShot.size) return 0;
    let added = 0;
    const extra = {};
    units.forEach((unit) => {
      const have = new Set(unit.assets || []);
      const fresh = [];
      unitShotNumbers(unit).forEach((no) => {
        (byShot.get(no) || []).forEach((code) => {
          if (have.has(code)) return;
          have.add(code);
          (unit.assets || (unit.assets = [])).push(code);
          fresh.push(code);
          added += 1;
        });
      });
      if (fresh.length) extra[unit.id] = fresh;
    });
    // 记下来：刷新页面后 raw 重新解析会丢掉这些编号，靠它叠回去
    if (Object.keys(extra).length) {
      state.assetExtra = { ...(state.assetExtra || {}), ...extra };
      persist();
    }
    return added;
  }

  /** 多选导入：以 09 JSON 为主源，其余文件只做镜数核对 / 素材名称补全 / 台词并入 */
  async function importFiles(fileList) {
    const raw = Array.from(fileList || []);
    // 文件夹里会混着图片：只留文本镜表 + zip
    const files = raw.filter(
      (file) =>
        file &&
        file.name &&
        !file.name.startsWith(".") &&
        /\.(md|markdown|txt|csv|json|zip)$/i.test(file.name)
    );
    if (raw.length > files.length) {
      logLine(`已忽略 ${raw.length - files.length} 个非文本文件（图片等）`, "info");
    }
    if (!files.length) return;

    // 压缩包：解出里面的文本镜表 + 素材文件（素材图/ 素材音频/），文本走多选流程，素材进素材库
    const expanded = [];
    const zipAssets = [];
    for (const file of files) {
      if (!/\.zip$/i.test(file.name)) {
        expanded.push(file);
        continue;
      }
      try {
        const inner = await unzipPack(file);
        if (inner.media.length) zipAssets.push(...inner.media);
        if (!inner.texts.length) {
          logLine(`${file.name} 里没有可解析的文本镜表`, inner.media.length ? "info" : "warn");
        } else {
          logLine(
            `已解压 ${file.name}：${inner.texts.length} 个文本文件${inner.media.length ? `、${inner.media.length} 个素材（图片/音频）` : ""}`,
            "ok"
          );
          expanded.push(...inner.texts);
        }
      } catch (error) {
        logLine(`解压 ${file.name} 失败：${error.message}`, "err");
        toast(`解压 ${file.name} 失败：${error.message}`, "err");
      }
    }
    if (!expanded.length) {
      if (zipAssets.length) await importAssetFolder(zipAssets, { fromPack: true });
      return;
    }
    if (expanded.length === 1) {
      await importFile(expanded[0]);
      if (zipAssets.length) await importAssetFolder(zipAssets, { fromPack: true });
      return;
    }

    const entries = [];
    for (const file of expanded) {
      if (file.size > 4 * 1024 * 1024) {
        logLine(`跳过 ${file.name}：超过 4MB`, "warn");
        continue;
      }
      try {
        entries.push({ file, text: await file.text() });
      } catch (error) {
        logLine(`读取 ${file.name} 失败：${error.message}`, "err");
      }
    }
    entries.forEach((entry) => {
      entry.kind = packKindOf(entry.file.name, entry.text);
    });
    // 附表不参与主源与镜数核对：03 只用于补名称，02 只提示，00/05/07 直接忽略
    const ignored = entries.filter((entry) => ["doc", "discussion", "negative", "aux"].includes(entry.kind));
    const usable = entries.filter((entry) => !PACK_KIND_HINT[entry.kind]);
    if (ignored.length) {
      logLine(`已忽略非镜表：${ignored.map((entry) => entry.file.name).join("、")}`, "info");
    }
    if (!usable.length) {
      toast(PACK_KIND_HINT[entries[0].kind] || "选中的文件里没有镜表（09 / 07 / 05 / 13 / 12 / 01）", "info");
      return;
    }

    // 13 分段投喂优先：每段 ≤15 秒，正好落在 H3 单次 4—15 秒的范围内
    const primaryOrder = ["segments", "units", "json", "csv", "txt", "shots"];
    const primary = primaryOrder.map((kind) => usable.find((entry) => entry.kind === kind)).find(Boolean);
    const main = primary || usable[0];
    if (!main) return;
    importRaw(main.text, main.file.name);

    // 14 挂图清单：出包端算好的「段 / 镜 → 图位 → 素材文件」，优先于从正文猜图位
    const attachEntry = entries.find((entry) => entry.kind === "attach");
    if (attachEntry) {
      applyAttachManifest(attachEntry.text, attachEntry.file.name);
    } else if (state.doc && state.doc.units.length) {
      logLine(
        "这次没选 14-挂图清单.json：挂图退回「按素材编号在素材库里找」，图位可能和提示词里的 <Picture N> 对不上",
        "warn"
      );
    }

    // 同一份包的几份镜表：镜数不一致就以主源为准，并在日志里说清楚。
    // 13 是 34 段、12 是 15 单元，直接比单元数没有意义，统一按「覆盖到的全片镜头号」算
    const counts = primaryOrder
      .map((kind) => {
        const entry = usable.find((item) => item.kind === kind);
        if (!entry) return null;
        try {
          const doc = parseAnyStoryboard(entry.text);
          const shots = new Set();
          (doc.units || []).forEach((unit) => unitShotNumbers(unit).forEach((no) => shots.add(no)));
          return { kind, total: shots.size, name: entry.file.name };
        } catch (error) {
          return null;
        }
      })
      .filter(Boolean);
    if (counts.length > 1) {
      const label = counts.map((item) => `${PACK_KIND_LABEL[item.kind]} ${item.total} 镜`).join(" / ");
      const primaryCount = counts.find((item) => item.kind === main.kind);
      const differ = primaryCount && counts.some((item) => item.total !== primaryCount.total);
      if (differ) {
        logLine(`同一份包镜数不一致：${label}；已按 ${PACK_KIND_LABEL[main.kind]} 导入，其余仅作核对`, "warn");
      } else {
        logLine(`同一份包镜数一致：${label}`, "ok");
      }
    }

    // 03 素材表：补「编号 → 类型·名称」，09 自带 assets 时以 09 为准
    const assetEntry = entries.find((entry) => entry.kind === "assets");
    if (assetEntry && state.doc) {
      const names = parseAssetNames(assetEntry.text);
      const existing = state.doc.assetNames || {};
      const added = Object.keys(names).filter((code) => !existing[code]);
      if (Object.keys(names).length) {
        // 12 / 13 单元稿正文里的名称是从「素材绑定」行猜的（`E-02 正打机位基准图` 这种会把场景编号当名字），
        // 有 03 素材表时以 03 为准；其他来源（09 主源）仍以文档自带的为准
        const merged = state.doc.structured ? { ...existing, ...names } : { ...names, ...existing };
        // 六段式正文里场景/道具只有英文名；03 有中文名时以中文为准
        Object.keys(names).forEach((code) => {
          const oldName = existing[code];
          if (oldName && !/[\u4e00-\u9fff]/.test(oldName) && /[\u4e00-\u9fff]/.test(names[code])) {
            merged[code] = names[code];
          }
        });
        state.doc.assetNames = merged;
        logLine(`已从 03 素材表读入 ${Object.keys(names).length} 条名称（新增 ${added.length} 条）`, "ok");
        renderList();
      }
    }
    // 04 声音与对白表：台词按全片镜号并进对应卡的「对白」栏
    const voiceEntry = entries.find((entry) => entry.kind === "voicedlg");
    if (voiceEntry && state.doc) {
      const pack = parseVoiceDialoguePack(voiceEntry.text);
      if (pack) {
        const added = mergeVoiceDialogue(state.doc.units, pack);
        if (added) {
          renderList();
          logLine(`已从 04 声音与对白表并入 ${added} 句台词`, "ok");
        }
      }
    }
    // 12 单元稿的「素材绑定」常是「待回填」，新版更是只写名字不给编号：
    // 先按 03 / 09 的名称表按图位顺序补，补不到的再按镜号从 09 的 assetRefs 兜底
    const jsonEntry = entries.find((entry) => entry.kind === "json");
    let jsonShots = [];
    if (jsonEntry && state.doc) {
      try {
        const data = JSON.parse(jsonEntry.text);
        jsonShots = Array.isArray(data.shots) ? data.shots : [];
        const merged = mergePackAssetNames(Array.isArray(data.assets) ? data.assets : []);
        if (merged) logLine(`已从 09 分镜表读入 ${merged} 条素材名称`, "ok");
      } catch (error) {
        /* JSON 不合法就当没有 */
      }
    } else if (!jsonEntry && state.doc && state.doc.units.some((unit) => unit.structuredPrompt)) {
      logLine("这次没选 09-分镜表.json：素材编号只能从正文里抽，可能不全；建议整包多选导入", "warn");
    }
    if (state.doc) {
      // 挂图清单（13 v10 起）：出包端已算好「段内图位 → 素材编号」，先按它挂，再退回按名字猜
      const bindingsEntry = entries.find((entry) => entry.kind === "bindings");
      if (bindingsEntry && state.doc.segmentContract) {
        const applied = applyBindingManifest(parseBindingManifest(bindingsEntry.text));
        if (applied) {
          renderList();
          logLine(`已按挂图清单对上 ${applied} 段的图位编号`, "ok");
        }
      }
      const resolved = resolveBindingAssets(state.doc.units, state.doc.assetNames);
      if (resolved) {
        renderList();
        logLine(`已按名称补上 ${resolved} 个单元的素材编号`, "ok");
      }
      const voiced = resolveAudioRefs(state.doc.units, state.doc.assetNames);
      if (voiced) logLine(`已按名称补上 ${voiced} 条音色参考编号`, "ok");
      // 图位在 03 里找不到编号时不能静默丢图：这些参考图会被跳过
      const orphans = [];
      state.doc.units.forEach((unit) => (unit.assetBindings || []).forEach((bind) => {
        if (bind && !bind.code && bind.name) orphans.push(`${unit.id}「${bind.name}」`);
      }));
      if (orphans.length) {
        logLine(
          `有 ${orphans.length} 个图位在 03 素材表里找不到编号，这些图会被跳过：${orphans.slice(0, 4).join("、")}${orphans.length > 4 ? "…" : ""}`,
          "warn"
        );
      }
      // 13 段清单：衔接列决定 17 / 20 / 25 / 30 接上一段尾帧，其余段首帧图锚定
      const manifestEntry = entries.find((entry) => entry.kind === "manifest");
      if (manifestEntry && state.doc.segmentContract) {
        const applied = applySegmentManifest(parseSegmentManifest(manifestEntry.text));
        if (applied) logLine(`已按 13 段清单核对 ${applied} 段（镜数 / 时长 / 帧数 / 素材 / 台词）`, "ok");
      }
      if (jsonShots.length) crossCheckWithShots(state.doc.units, jsonShots);
      if (state.doc.units.some((unit) => !(unit.assets || []).length)) {
        const added = mergeShotAssets(state.doc.units, jsonShots);
        if (added) {
          renderList();
          logLine(`已从 09 分镜表按镜号补 ${added} 条素材编号`, "ok");
        }
      }
    }
    persist();
    if (entries.some((entry) => entry.kind === "frames")) {
      logLine("02 首尾帧表暂不单独导入（首尾帧已随 09 / 12 进卡）", "info");
    }
    // 压缩包里带的 素材图/ 素材音频/ 一起进素材库（整包导入一步到位，不用再单独选文件夹）
    if (zipAssets.length) {
      await importAssetFolder(zipAssets, { fromPack: true });
    }
  }

  // ---------- 事件绑定 ----------

  el.pick.addEventListener("click", () => el.file.click());

  el["pick-assets"].addEventListener("click", () => el.folder.click());

  el["pick-folder"].addEventListener("click", () => el["pack-folder"].click());

  el["pack-folder"].addEventListener("change", () => {
    const files = Array.from(el["pack-folder"].files || []);
    el["pack-folder"].value = "";
    importFiles(files).catch((error) => toast("读取文件失败：" + error.message, "err"));
  });

  el.folder.addEventListener("change", () => {
    const files = Array.from(el.folder.files || []);
    el.folder.value = "";
    importAssetFolder(files).catch(() => {});
  });

  el.file.addEventListener("change", () => {
    const files = Array.from(el.file.files || []);
    el.file.value = "";
    importFiles(files).catch((error) => toast("读取文件失败：" + error.message, "err"));
  });

  el["paste-toggle"].addEventListener("click", () => {
    el.paste.hidden = !el.paste.hidden;
    if (!el.paste.hidden) el.text.focus();
  });

  el.update.addEventListener("click", runPanelUpdate);

  el["log-copy"].addEventListener("click", () => {
    const text = state.log
      .map((item) => `${logTime(item.at)} [${item.kind || "info"}] ${item.text || ""}`)
      .join("\n");
    if (!text) {
      toast("日志还是空的", "err");
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => toast("日志已复制到剪贴板", "ok"),
        () => toast("复制失败，请手动选中日志文本", "err")
      );
    } else {
      toast("当前环境不支持剪贴板", "err");
    }
  });

  el["log-clear"].addEventListener("click", () => {
    state.log = [];
    persist();
    renderLog();
    toast("日志已清空");
  });

  el.parse.addEventListener("click", () => importRaw(el.text.value, "粘贴内容"));

  el.clear.addEventListener("click", () => {
    state.raw = "";
    state.doc = null;
    state.applied = {};
    state.stale = {};
    state.fingerprint = {};
    state.videos = {};
    state.verdict = {};
    el.text.value = "";
    persist();
    renderAll();
    refreshReady();
    toast("已清空");
  });

  // 设置项
  el.contvideo.checked = settings().continuityVideo !== false;
  el.contvideo.addEventListener("change", () => {
    settings().continuityVideo = el.contvideo.checked;
    persist();
    toast(el.contvideo.checked ? "跨镜接续：开启" : "跨镜接续：关闭（不再接上一镜视频）", "ok");
  });

  el.fightauto.checked = settings().fightAuto !== false;
  el.fightauto.addEventListener("change", () => {
    settings().fightAuto = el.fightauto.checked;
    persist();
    toast(el.fightauto.checked ? "武打 LoRA：按分镜自动开关" : "武打 LoRA：不再自动开关，只认卡片手动设置", "ok");
  });

  el.mode.value = settings().mode;
  el.mode.addEventListener("change", () => {
    settings().mode = el.mode.value;
    persist();
  });

  el.quality.value = settings().quality;
  el.quality.addEventListener("input", () => {
    settings().quality = el.quality.value;
    persist();
  });

  el.negative.value = settings().negative;
  el.negative.addEventListener("input", () => {
    settings().negative = el.negative.value;
    persist();
  });

  el.syncneg.checked = !!settings().syncNegative;
  el.syncneg.addEventListener("change", () => {
    settings().syncNegative = el.syncneg.checked;
    persist();
  });

  el.seed.value = settings().seed;
  el.seed.addEventListener("change", () => {
    settings().seed = Math.max(0, Math.floor(Number(el.seed.value) || 0));
    el.seed.value = settings().seed;
    persist();
    renderList();
  });

  el.random.checked = !!settings().randomSeed;
  el.random.addEventListener("change", () => {
    settings().randomSeed = el.random.checked;
    el.seed.disabled = el.random.checked;
    persist();
    renderList();
  });
  el.seed.disabled = !!settings().randomSeed;

  el.dice.addEventListener("click", () => {
    settings().seed = Math.floor(Math.random() * 4294967295);
    el.seed.value = settings().seed;
    persist();
    renderList();
  });

  const nodeSelectMap = {
    "node-positive": "positive",
    "node-negative": "negative",
    "node-sampler": "sampler",
    "node-latent": "latent",
    "node-image": "image",
  };
  Object.keys(nodeSelectMap).forEach((key) => {
    el[key].addEventListener("change", () => {
      settings().nodeIds[nodeSelectMap[key]] = el[key].value;
      persist();
    });
  });

  el.detect.addEventListener("click", () => {
    const auto = autoDetectTargets(app);
    const ids = settings().nodeIds;
    if (auto.positive) ids.positive = String(auto.positive.id);
    if (auto.negative) ids.negative = String(auto.negative.id);
    if (auto.sampler) ids.sampler = String(auto.sampler.id);
    if (auto.latent) ids.latent = String(auto.latent.id);
    if (auto.image) ids.image = String(auto.image.id);
    persist();
    renderNodeSelects();
    const found = [
      auto.positive ? "正向" : "",
      auto.negative ? "负面" : "",
      auto.sampler ? "采样器" : "",
      auto.latent ? "画幅" : "",
      describeImageEntry(findImageEntry(app)) !== "无（纯文生视频）" ? "素材入口" : "",
    ].filter(Boolean);
    toast(found.length ? `已识别：${found.join("、")}` : "没有识别到可用节点，请先打开工作流", found.length ? "ok" : "err");
    refreshReady();
  });

  el.redetect.addEventListener("click", () => el.detect.click());

  el.diagnose.addEventListener("click", () => {
    const nodes = ((app.graph && (app.graph.nodes || app.graph._nodes)) || []).filter(Boolean);
    const plan = planInfoSafe();
    const auto = autoDetectTargets(app);
    const model = detectModelProfile(app);
    const text = [
      `版本 ${PANEL_VERSION}`,
      `节点 ${nodes.length}`,
      `模型 ${model ? model.name : "通用（未识别，仅按基础规则）"}`,
      plan ? `H3 计划 ${plan.shots.length} 镜` : "H3 计划 无",
      `提示词 ${auto.positive ? "有" : "无"}`,
      `采样器 ${auto.sampler ? "有" : "无"}`,
      `画幅 ${auto.latent ? "有" : "无"}`,
      `素材入口 ${describeImageEntry(findImageEntry(app))}`,
      `首帧图 ${currentImageValue()}`,
      `参考图 ${findTaggedPictureNodes(app).length} 张 / 入口 ${taggedReferenceTargets(app).length}`,
    ].join(" · ");
    el["ready-text"].textContent = text;
    toast(text, "ok");
  });

  el["refresh-nodes"].addEventListener("click", () => {
    renderNodeSelects();
    toast("节点列表已刷新");
  });

  el.chips.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-scene]");
    if (!chip) return;
    const value = chip.dataset.scene;
    state.filterScene = value === "all" ? "all" : Number(value);
    state.renderLimit = 80;
    renderChips();
    renderList();
  });

  el.search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = el.search.value;
      state.renderLimit = 80;
      renderList();
    }, 120);
  });

  el.next.addEventListener("click", applyNextUnit);

  el.auto.addEventListener("change", () => {
    if (el.auto.checked) {
      runAuto();
      return;
    }
    autoStopRequested = true;
    if (autoRunning) setAutoStatus("停止中：等当前这镜跑完…");
  });

  el["hide-done"].addEventListener("change", () => {
    state.hideDone = el["hide-done"].checked;
    state.renderLimit = 80;
    renderList();
  });

  el.assets.addEventListener("change", (event) => {
    const target = event.target;
    if (!target || !target.dataset) return;
    if (target.dataset.el === "cutout") {
      settings().cutout = !!target.checked;
      resetUploads();
      persist();
      toast(settings().cutout ? "已开启白底自动抠图，下次应用会重新上传素材" : "已关闭自动抠图，下次应用会重新上传原图", "ok");
    } else if (target.dataset.el === "cutout-bg") {
      settings().cutoutBg = target.value;
      resetUploads();
      persist();
      toast("抠图底色已更新，下次应用会重新上传素材", "ok");
    } else if (target.dataset.el === "local-share-url") {
      settings().localShareUrl = String(target.value || "").trim() || DEFAULT_LOCAL_SHARE_URL;
      persist();
      probeLocalShare(true).then((info) => {
        setLocalShareStatus(info);
        toast(info ? "本地素材服务已连接" : "没检测到本地素材服务：确认已在本机启动 bat", info ? "ok" : "err");
      });
    } else if (target.dataset.el === "local-share-public") {
      settings().localSharePublic = String(target.value || "").trim();
      persist();
      probeLocalShare(true).then((info) => setLocalShareStatus(info));
      toast("外网地址已保存：下次上传素材时按它给服务器拉取", "ok");
    } else if (target.dataset.el === "drop-cn-sound") {
      settings().dropCnSound = !!target.checked;
      persist();
      toast(
        settings().dropCnSound
          ? "已开启：音效段是中文时不再写入，提示词保持纯英文"
          : "已关闭：音效段按手册原文写入",
        "ok"
      );
    } else if (target.dataset.tag) {
      const code = target.dataset.tag;
      const value = String(target.value || "").trim().replace(/^@+/, "").replace(/\s+/g, "_");
      if (value) state.tags[code] = value;
      else delete state.tags[code];
      persist();
      target.value = referenceTagFor(code);
      renderAssets();
    }
  });

  el.assets.addEventListener("input", (event) => {
    const rule = event.target && event.target.closest ? event.target.closest('[data-el="rule"]') : null;
    if (!rule) return;
    settings().referenceRule = String(rule.value || "").trim() ? rule.value : "";
    persist();
  });

  el.assets.addEventListener("click", (event) => {
    const clear = event.target.closest('[data-act="clear-library"]');
    if (clear) {
      if (!window.confirm("清空素材库，并移除面板创建的参考图节点与加载图像？")) return;
      clearLibraryAndRefs();
      return;
    }
    const ruleDefault = event.target.closest('[data-act="rule-default"]');
    if (ruleDefault) {
      settings().referenceRule = "";
      persist();
      renderAssets();
      toast("参考图规则已恢复为面板内置版本", "ok");
      return;
    }
    const ruleWrite = event.target.closest('[data-act="rule-write"]');
    if (ruleWrite) {
      const field = el.assets.querySelector('[data-el="rule"]');
      const value = String((field && field.value) || "");
      settings().referenceRule = value.trim() ? value : "";
      persist();
      const count = Math.max(1, referenceImageSlots(app).length);
      const text = referenceRulePrefix(count);
      const saved = writeRuleBridgeText(app, text);
      const info = planInfoSafe();
      if (info && String(info.plan.prompt_prefix || "").startsWith(AUTO_PREFIX_MARK)) {
        writePlanPromptPrefix(app, "");
      }
      toast(
        saved ? "参考图规则已存进规则桥（运行时临时拼进提示词）" : "没有找到规则桥节点，先点「应用这一镜」",
        saved ? "ok" : "err"
      );
      renderAssets();
      return;
    }
    const clearRefs = event.target.closest('[data-act="clear-refs"]');
    if (clearRefs) {
      clearReferenceSlots();
      return;
    }
    const uploadAssets = event.target.closest('[data-act="upload-assets"]');
    if (uploadAssets) {
      uploadAssets.disabled = true;
      syncLibraryToComfy().finally(() => {
        uploadAssets.disabled = false;
      });
      return;
    }
    const localCheck = event.target.closest('[data-act="local-share-check"]');
    if (localCheck) {
      probeLocalShare(true).then((info) => {
        setLocalShareStatus(info);
        toast(
          info
            ? "本地素材服务已连接：上传素材时会由服务器直接拉取"
            : "没检测到本地素材服务：请在本机双击「启动本地素材服务.bat」后再点检测",
          info ? "ok" : "err"
        );
      });
      return;
    }
    const localDownload = event.target.closest('[data-act="local-share-download"]');
    if (localDownload) {
      downloadLocalSharePackage();
      return;
    }
    const button = event.target.closest('[data-act="wire-refs"]');
    if (!button) return;
    button.disabled = true;
    wireReferences().finally(() => {
      button.disabled = false;
    });
  });

  el["first-image"].addEventListener("change", () => {
    const active = nextUnitForFrame();
    if (!active) return;
    const value = el["first-image"].value;
    if (value) state.images[active.id] = value;
    else delete state.images[active.id];
    persist();
    renderList();
  });

  el["plan-shot"].addEventListener("change", () => {
    state.planIndex = Math.max(0, Math.floor(Number(el["plan-shot"].value) || 0));
    renderPlanRow();
  });

  let planSyncArmed = false;
  let planSyncTimer = null;
  el["plan-sync"].addEventListener("click", () => {
    if (!state.doc || !state.doc.units.length) {
      toast("先导入分镜文档", "err");
      return;
    }
    const info = planInfoSafe();
    if (!info) {
      toast("当前工作流不是 H3 计划工作流", "err");
      return;
    }
    const count = state.doc.units.length;
    if (!planSyncArmed) {
      planSyncArmed = true;
      el["plan-sync"].textContent = `确认替换 ${count} 镜？`;
      clearTimeout(planSyncTimer);
      planSyncTimer = setTimeout(() => {
        planSyncArmed = false;
        el["plan-sync"].textContent = "⇩ 写入全部";
      }, 4000);
      return;
    }
    planSyncArmed = false;
    clearTimeout(planSyncTimer);
    el["plan-sync"].textContent = "⇩ 写入全部";
    const baseSeed = Math.max(0, Math.floor(Number(settings().seed) || 0));
    const shots = state.doc.units.map((unit, index) => ({
      id: unit.id,
      prompt: buildPlanPrompt(unit),
      length: alignedFrames(unit.duration || 8),
      steps: unit.params.steps,
      seed: String(baseSeed + index),
    }));
    info.plan.shots = shots;
    const result = writeH3Plan(app, info.plan);
    if (!result.ok) {
      toast(result.message, "err");
      return;
    }
    state.planIndex = 0;
    renderPlanRow();
    toast(`已把 ${count} 镜写入 H3 计划（替换原有镜头）`, "ok");
  });

  el["draft-select"].addEventListener("change", () => {
    if (el["draft-select"].value === "draft") enterDraft();
    else finishDraft();
    // 切换失败（工作流没有可调控件）时把下拉框拨回真实状态
    updateDraftRow();
  });

  // 手填步数 / 像素：按当前档位（草稿或成片）记住，后面应用和全自动都按这个值走
  if (el["quality-steps"]) {
    el["quality-steps"].addEventListener("change", () => {
      // 清空 = 恢复默认（草稿 6 步 / 成片按单元档位）
      if (String(el["quality-steps"].value).trim() === "") {
        if (state.draftBase) settings().stepsDraft = null;
        else settings().stepsFinal = null;
        persist();
        updateDraftRow();
        renderOverview();
        return;
      }
      const value = Math.round(Number(el["quality-steps"].value));
      if (!Number.isFinite(value) || value < 1) {
        updateDraftRow();
        return;
      }
      if (state.draftBase) settings().stepsDraft = value;
      else settings().stepsFinal = value;
      persist();
      updateDraftRow();
      renderOverview();
      toast(`步数已设为 ${value}（${state.draftBase ? "草稿" : "成片"}）`, "ok");
    });
  }

  if (el["quality-mp"]) {
    el["quality-mp"].addEventListener("change", () => {
      // 清空 = 恢复默认（草稿 0.25MP / 成片 1.5MP）
      if (String(el["quality-mp"].value).trim() === "") {
        if (state.draftBase) settings().mpDraft = null;
        else settings().mpFinal = null;
        persist();
        updateDraftRow();
        renderOverview();
        return;
      }
      const value = Math.round(Number(el["quality-mp"].value) * 100) / 100;
      if (!Number.isFinite(value) || value <= 0) {
        updateDraftRow();
        return;
      }
      if (state.draftBase) settings().mpDraft = value;
      else settings().mpFinal = value;
      // 计划链成片：像素档直接写计划宽高，改完立刻能看到新画幅
      if (!state.draftBase) {
        const current = getPlanResolution(app);
        const size = current ? sizeForMegapixels(value, current.width, current.height) : null;
        if (size) setPlanResolution(app, size.width, size.height);
      }
      persist();
      updateDraftRow();
      renderOverview();
      toast(`像素档已设为 ${value}MP（${state.draftBase ? "草稿" : "成片"}）`, "ok");
    });
  }

  el["refresh-images"].addEventListener("click", () => {
    loadImageFiles();
    toast("已刷新首帧图列表");
  });

  // 分镜总清单：行内直接标合格/不合格、点成片名看视频
  if (el.overview) {
    el.overview.addEventListener("click", (event) => {
      const target = event.target.closest("[data-ov]");
      if (!target) return;
      if (target.dataset.ov === "downloadall") {
        downloadAllVideos();
        return;
      }
      if (target.dataset.ov === "sync-videos") {
        syncVideosFromOutputs({ silent: false, forceAll: true }).catch(() => {});
        return;
      }
      const unitId = target.dataset.id;
      if (!unitId) return;
      if (target.dataset.ov === "watch") {
        openShotPlayer(unitId);
        return;
      }
      setVerdict(unitId, target.dataset.ov === "pass" ? "pass" : "fail");
    });

    // 勾选决定全自动跑不跑这一镜；全选框控制整批
    el.overview.addEventListener("change", (event) => {
      const box = event.target.closest("[data-pick]");
      if (!box) return;
      const units = state.doc ? state.doc.units : [];
      if (box.dataset.pick === "all") {
        if (box.checked) state.selected = {};
        else units.forEach((unit) => { state.selected[unit.id] = false; });
      } else if (box.checked) {
        delete state.selected[box.dataset.pick];
      } else {
        state.selected[box.dataset.pick] = false;
      }
      persist();
      renderOverview();
      renderProgress();
    });
  }

  // 打开分镜总清单时顺手从输出目录补一次成片（自动模式跑完 / 刷新页面后漏记的都能补回来）
  if (el["overview-box"]) {
    el["overview-box"].addEventListener("toggle", () => {
      if (el["overview-box"].open) {
        syncVideosFromOutputs({ silent: true, allowChain: serverExecuting }).catch(() => {});
      }
    });
  }

  el.list.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-act]");
    if (!button) return;
    if (button.dataset.act === "more") {
      state.renderLimit = (state.renderLimit || 80) + 80;
      renderList();
      return;
    }
    const card = button.closest("[data-id]");
    if (!card) return;
    const unit = findUnit(card.dataset.id);
    if (!unit) return;

    const act = button.dataset.act;

    if (act === "expand") {
      state.expanded[unit.id] = !state.expanded[unit.id];
      renderList();
      return;
    }

    if (act === "sample") {
      openSampler(unit);
      return;
    }

    if (act === "fight") {
      state.fight[unit.id] = !unitFight(unit).on;
      persist();
      renderList();
      return;
    }

    if (act === "watch") {
      openShotPlayer(unit.id);
      return;
    }

    if (act === "pass") {
      setVerdict(unit.id, "pass");
      return;
    }

    if (act === "fail") {
      setVerdict(unit.id, "fail");
      return;
    }

    if (act === "verdict") {
      // 待检 → 合格 → 不合格 → 待检
      const current = state.verdict[unit.id];
      setVerdict(unit.id, current === "pass" ? "fail" : current === "fail" ? "" : "pass");
      return;
    }

    if (act === "copy") {
      // H3 计划：复制真正会写入的英文结构；普通工作流：按当前语言设置拼
      const text = planInfoSafe()
        ? buildPlanPrompt(unit)
        : buildPrompt(unit, { mode: settings().mode, quality: settings().quality });
      if (!text) {
        setCardMessage(unit, "没有可复制的提示词", "err");
        return;
      }
      const done = () => setCardMessage(unit, "提示词已复制到剪贴板", "ok");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, () => {
          setCardMessage(unit, "复制失败，请手动选择文本", "err");
        });
      } else {
        setCardMessage(unit, "当前环境不支持剪贴板", "err");
      }
      return;
    }

    if (act === "prompt") {
      const result = applyPromptToUnit(unit);
      markApplied(unit, result.ok);
      setCardMessage(unit, result.message, result.ok ? "ok" : "err");
      toast(result.message, result.ok ? "ok" : "err");
      return;
    }

    if (act === "params") {
      const result = applyParamsToUnit(unit);
      markApplied(unit, result.ok);
      setCardMessage(unit, result.message, result.ok ? "ok" : "err");
      toast(result.message, result.ok ? "ok" : "err");
      return;
    }

    if (act === "all") {
      try {
        const fight = applyUnitFight(unit);
        const prompt = applyPromptToUnit(unit);
        const params = applyParamsToUnit(unit);
        const image = await applyVisualToUnit(unit);
        const ok = prompt.ok && params.ok && image.ok;
        markApplied(unit, ok);
        if (ok) advancePlanAfterApply();
        const message = [image.message, prompt.message, params.message, fight.message].filter(Boolean).join("；");
        setCardMessage(unit, ok ? `${message}。回 ComfyUI 点「运行」即可` : message, ok ? "ok" : "err");
        toast(ok ? `${unit.id} 已写入，回 ComfyUI 点「运行」` : `${unit.id}：${message}`, ok ? "ok" : "err");
        refreshReady();
      } catch (error) {
        const detail = error && error.message ? error.message : String(error);
        setCardMessage(unit, `应用失败：${detail}`, "err");
        toast(`应用失败：${detail}`, "err");
      }
    }
  });

  // 拖拽导入
  let dragDepth = 0;
  root.addEventListener("dragenter", (event) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepth += 1;
    root.classList.add("dragging");
  });
  root.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  root.addEventListener("dragleave", (event) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) root.classList.remove("dragging");
  });
  root.addEventListener("drop", (event) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepth = 0;
    root.classList.remove("dragging");
    const dataTransfer = event.dataTransfer;
    if (!dataTransfer) return;
    // 拖进来的可能是文件夹或 zip：先把 entry 同步取出来（异步后 items 会失效）
    const entries = Array.from(dataTransfer.items || [])
      .map((item) => (item.webkitGetAsEntry ? item.webkitGetAsEntry() : null))
      .filter(Boolean);
    if (entries.length) {
      const collected = [];
      Promise.all(entries.map((entry) => entryFiles(entry, collected)))
        .then(() => {
          if (collected.length) {
            return importFiles(collected);
          }
          const files = Array.from(dataTransfer.files || []);
          return files.length ? importFiles(files) : undefined;
        })
        .catch((error) => toast("读取文件失败：" + error.message, "err"));
      return;
    }
    const files = Array.from(dataTransfer.files || []);
    if (files.length) importFiles(files).catch((error) => toast("读取文件失败：" + error.message, "err"));
  });

  // 上传在跑的时候刷新/关页会中断，先拦一下
  window.addEventListener("beforeunload", (event) => {
    if (librarySync && librarySync.running) {
      event.preventDefault();
      event.returnValue = "";
    }
  });

  el.guide.open = !state.doc;
  installDraftQueueHook();
  installWorkflowLoadHook();
  renderAll();
  refreshReady();
  loadImageFiles();
  // ComfyUI 正在跑任务时每 5 秒扫一次输出目录：H3 链式工作流一段一段落盘，总清单要跟着长
  activeOutputPoll = () => {
    if (!state.doc || !root || !root.isConnected) return;
    syncVideosFromOutputs({ silent: true, allowChain: true }).catch(() => {});
  };
  syncVideosFromOutputs({ silent: true, allowChain: serverExecuting }).catch(() => {});
  // 上次自动模式停在哪：重建面板后继续显示，方便查原因
  if (state.autoNote) setAutoStatus(state.autoNote);

  return {
    refresh() {
      renderAll();
      refreshReady();
      syncVideosFromOutputs({ silent: true, allowChain: serverExecuting }).catch(() => {});
    },
    importRaw(text, sourceName) {
      importRaw(text, sourceName);
    },
  };
}
