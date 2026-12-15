import { useCreativeLayout, useCreativeState } from "@/app/canvas/CreativeLayout";
import { t } from "@/i18n";
import { store } from "../../store/projectStore";
import { Checkbox, Empty, Modal, Spin, Tabs } from "antd";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useWorkbenchSurfaceRoot } from "../layout/workbenchSurface";
import { IconSymbol } from "../components/IconSymbol";
import { getDomainRevision, subscribeDomain } from "../../store/domainReactivity";
import {
  editorMediaUsage,
  listEditorMediaCandidates,
  type EditorMediaCandidate,
} from "../../services/editorMediaCatalog";
import { mediaPosterUrl } from "../../services/mediaPoster";
import { editorMediaClock } from "./editorMediaPresentation";
import type { MediaBatchResult, MediaImportFailure } from "./openReel/mediaBatchImport";

/**
 * 剪辑台「添加媒体」的宿主选择器。
 *
 * 参考实现里剪辑台不弹操作系统文件框：宿主把自己真实拥有的资源清单（连线产物 /
 * 画布产物 / 项目素材）交给一个资源选择器，用户在里面挑，确认后才由宿主取字节导入。
 * 候选集、稳定 key 与「已添加」判定全部来自 services/editorMediaCatalog，
 * 与 Agent 的 video_project_media 是同一份数据，两侧不会挑出不同素材。
 */

const MAX_SELECTION = 50;
const TYPE_FILTERS = [
  { id: "all", label: t("ui.taskAdapter.label.778fc8f9") },
  { id: "video", label: t("ui.canvasMediaActions.text.fa4e33b6") },
  { id: "audio", label: t("ui.canvasAdapter.label.461189f1") },
  { id: "image", label: t("ui.canvasMediaActions.text.be8da62e") },
] as const;

type TypeFilter = (typeof TYPE_FILTERS)[number]["id"];
type Tab = "connected" | "canvas" | "material";
const TABS: Array<{ id: Tab; label: string; empty: string }> = [
  {
    id: "connected",
    label: t("ui.AssetPickerDialog.label.c473459b"),
    empty: t("ui.AssetPickerDialog.empty.f4118440"),
  },
  {
    id: "canvas",
    label: t("ui.AssetPickerDialog.label.0fd0d9da"),
    empty: t("ui.AssetPickerDialog.empty.f33ca6fc"),
  },
  {
    id: "material",
    label: t("ui.AssetPickerDialog.label.5be49fff"),
    empty: t("ui.AssetPickerDialog.empty.57a114e6"),
  },
];

function CandidateThumb({
  candidate,
  view,
  duration,
}: {
  candidate: EditorMediaCandidate;
  view: "grid" | "list";
  duration: string;
}) {
  const layout = useCreativeLayout();
  const [poster, setPoster] = useState(candidate.type === "image" ? candidate.previewUrl : "");
  useEffect(() => {
    if (candidate.type === "image") {
      setPoster(candidate.previewUrl);
      return;
    }
    let active = true;
    void mediaPosterUrl({ sourceFile: candidate.sourceFile, sourceUrl: candidate.previewUrl })
      .then((url) => {
        if (active) setPoster(url);
      })
      .catch(() => setPoster(""));
    return () => {
      active = false;
    };
  }, [candidate.type, candidate.sourceFile, candidate.previewUrl]);
  return layout("AssetPickerDialog.span", {
    "span.className": `ov-picker-thumb${view === "list" ? " list" : ""}`,
    "span.data-type": candidate.type,
    "span.content0": poster ? (
      <img src={poster} alt="" loading="lazy" />
    ) : (
      <IconSymbol
        name={candidate.type === "audio" ? "waveform" : candidate.type === "image" ? "image" : "film"}
      />
    ),
    "span.content1":
      duration && layout("AssetPickerDialog.ov-picker-duration", { "ov-picker-duration.content0": duration }),
  });
}

export function AssetPickerDialog({
  open,
  nodeId,
  project,
  busy,
  onClose,
  onConfirm,
  onLocalUpload,
}: {
  open: boolean;
  nodeId?: string;
  project: Record<string, any> | null | undefined;
  busy: boolean;
  onClose: () => void;
  onConfirm: (keys: string[]) => Promise<MediaBatchResult | void>;
  onLocalUpload: () => Promise<void>;
}) {
  // 候选清单是领域状态：画布新增产物或素材入库时，选择器要立刻看到同一份目录。
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const layout = useCreativeLayout();
  const surface = useWorkbenchSurfaceRoot();
  const [tab, setTab] = useState<Tab>("canvas");
  const [keyword, setKeyword] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [tag, setTag] = useState("");
  const [availableOnly, setAvailableOnly] = useState(false);
  const [mode, sendView] = useCreativeState("picker");
  const view = mode === "list" ? "list" : "grid";
  const [selected, setSelected] = useState<string[]>([]);
  const [failures, setFailures] = useState<MediaImportFailure[]>([]);

  const usage = editorMediaUsage(project);
  const allCandidates = listEditorMediaCandidates();
  const connected = new Set(
    store.project.edges.filter((edge: any) => edge.target === nodeId).map((edge: any) => edge.source),
  );
  const tabCandidates = allCandidates.filter((candidate) => {
    if (tab === "connected") return candidate.origin === "canvas" && connected.has(candidate.nodeId);
    return candidate.origin === (tab === "canvas" ? "canvas" : "material");
  });

  const tagList = [...new Set(tabCandidates.flatMap((candidate) => candidate.tags))].sort();

  const matchesFilters = (candidate: EditorMediaCandidate) => {
    if (typeFilter !== "all" && candidate.type !== typeFilter) return false;
    if (tag && !candidate.tags.includes(tag)) return false;
    const needle = keyword.trim().toLowerCase();
    if (!needle) return true;
    return [candidate.name, candidate.alias, candidate.nodeId].some((field) =>
      String(field || "")
        .toLowerCase()
        .includes(needle),
    );
  };

  const filtered = typeFilter !== "all" || Boolean(tag) || Boolean(keyword.trim());
  const filtersActive = filtered || availableOnly;
  const rows = tabCandidates.filter(matchesFilters);
  const visible = availableOnly ? rows.filter((candidate) => !usage.has(candidate)) : rows;

  const counts: Record<TypeFilter, number> = { all: 0, video: 0, audio: 0, image: 0 };
  for (const candidate of rows) {
    counts.all += 1;
    counts[candidate.type as TypeFilter] += 1;
  }

  useEffect(() => {
    if (!open) {
      setSelected([]);
      setFailures([]);
      setKeyword("");
      setTypeFilter("all");
      setTag("");
      setAvailableOnly(false);
      return;
    }
    setTab(connected.size ? "connected" : "canvas");
  }, [open, nodeId]);

  const toggle = (candidate: EditorMediaCandidate) => {
    setSelected((current) => {
      if (current.includes(candidate.key)) return current.filter((key) => key !== candidate.key);
      return current.length >= MAX_SELECTION ? current : [...current, candidate.key];
    });
  };

  const clearFilters = () => {
    setTypeFilter("all");
    setKeyword("");
    setTag("");
    setAvailableOnly(false);
  };

  const confirm = async () => {
    const result = await onConfirm(selected.slice());
    if (!result) return;
    setFailures(result.failures);
    // Successful uses have already been placed. A retry must only contain failures.
    setSelected(result.failures.map((failure) => failure.key));
  };

  const selectedNames = selected
    .map((key) => allCandidates.find((c) => c.key === key)?.name || "")
    .filter(Boolean);

  const renderTile = (candidate: EditorMediaCandidate) => {
    const added = usage.has(candidate);
    const order = selected.indexOf(candidate.key);
    const clock = candidate.durationSec > 0 ? editorMediaClock(candidate.durationSec) : "";
    return layout("AssetPickerDialog.button", {
      "button.key": candidate.key,
      "button.className": `ov-picker-tile${order >= 0 ? " selected" : ""}${added ? " added" : ""}`,
      "button.data-view": view,
      "button.disabled": busy,
      "button.aria-pressed": order >= 0,
      "button.title": candidate.name,
      "button.onClick": () => toggle(candidate),
      "button.content0": (
        <CandidateThumb candidate={candidate} view={view} duration={view === "grid" ? clock : ""} />
      ),
      "ov-picker-name.content0": candidate.name,
      "button.content2":
        view === "list" &&
        clock &&
        layout("AssetPickerDialog.ov-picker-duration2", { "ov-picker-duration2.content0": clock }),
      "button.content3": added
        ? layout("AssetPickerDialog.ov-picker-added", {
            "ov-picker-added.content1": t("ui.AssetPickerDialog.text.8aed81f8"),
          })
        : order >= 0 &&
          layout("AssetPickerDialog.ov-picker-order", { "ov-picker-order.content0": order + 1 }),
    });
  };

  if (!open || !surface) return null;
  // 挂进工作区内容区而不是剪辑台容器：剪辑器是独立 iframe，遮罩留在里面
  // 盖不住宿主侧，也会被容器裁剪成一小块。
  return (
    <Modal
      open
      centered
      width={920}
      title={t("ui.AssetPickerDialog.arialabel.9d557f2a")}
      footer={null}
      onCancel={onClose}
      maskClosable={!busy}
      keyboard={!busy}
      closable={!busy}
      getContainer={() => surface}
      className="ov-picker-modal"
      styles={{ body: { padding: 0 } }}
    >
      {layout("AssetPickerDialog.div3", {
        "div3.className": `ov-picker${failures.length ? " has-failures" : ""}`,
        "div3.content0": (
          <Tabs
            className="ov-picker-tabs"
            activeKey={tab}
            onChange={(key) => setTab(key as Tab)}
            items={TABS.map((item) => {
              const count = allCandidates.filter((c) =>
                item.id === "connected"
                  ? c.origin === "canvas" && connected.has(c.nodeId)
                  : c.origin === (item.id === "canvas" ? "canvas" : "material"),
              ).length;
              return {
                key: item.id,
                label: layout("AssetPickerDialog.ov-picker-tab-label", {
                  "ov-picker-tab-label.content0": item.label,
                  "span2.content0": count,
                }),
              };
            })}
          />
        ),
        "input.value": keyword,
        "input.onChange": (event: React.ChangeEvent<HTMLInputElement>) => setKeyword(event.target.value),
        "input.placeholder": t("ui.AssetPickerDialog.placeholder.781d5ebd"),
        "input.aria-label": t("ui.AssetPickerDialog.placeholder.781d5ebd"),
        "ov-picker-types.content0": TYPE_FILTERS.map((item) =>
          layout("AssetPickerDialog.button2", {
            "button2.key": item.id,
            "button2.className": typeFilter === item.id ? "active" : "",
            "button2.onClick": () => setTypeFilter(item.id),
            "span3.content0": item.label,
            "ov-picker-count.content0": counts[item.id],
          }),
        ),
        "ov-picker-aside.content2":
          tagList.length > 0 &&
          layout("AssetPickerDialog.ov-picker-tags", {
            "ov-picker-section-label.content0": t("ui.AssetPickerDialog.text.ae0a7afe"),
            "ov-picker-tags.content1": tagList.map((item) =>
              layout("AssetPickerDialog.button3", {
                "button3.key": item,
                "button3.className": tag === item ? "active" : "",
                "button3.onClick": () => setTag(tag === item ? "" : item),
                "button3.content0": item,
              }),
            ),
          }),
        "ov-picker-view.aria-label": t("ui.AssetPickerDialog.arialabel.cebbb470"),
        "button4.aria-pressed": view === "grid",
        "button4.onClick": () => sendView("grid"),
        "button4.title": t("ui.BottomModeBar.text.cd1bbb12"),
        "button5.aria-pressed": view === "list",
        "button5.onClick": () => sendView("list"),
        "button5.title": t("ui.AssetPickerDialog.title.d46f82fd"),
        "ov-picker-bar.content1": (
          <Checkbox
            className="ov-picker-available"
            checked={availableOnly}
            onChange={(event) => setAvailableOnly(event.target.checked)}
          >
            {t("ui.AssetPickerDialog.text.7c27d9e2")}
          </Checkbox>
        ),
        "ov-picker-bar.content2":
          tag &&
          layout("AssetPickerDialog.ov-picker-tag-chip", {
            "ov-picker-tag-chip.onClick": () => setTag(""),
            "ov-picker-tag-chip.content0": tag,
          }),
        "ov-picker-scroll.content0": (
          <Spin spinning={busy}>
            {layout("AssetPickerDialog.div", {
              "div.className": `ov-picker-grid${view === "list" ? " list" : ""}`,
              "ov-picker-upload.data-view": view,
              "ov-picker-upload.disabled": busy,
              "ov-picker-upload.onClick": () => void onLocalUpload(),
              "ov-picker-upload.content1": t("ui.AssetPickerDialog.text.16367f3d"),
              "div.content1": visible.map(renderTile),
              "div.content2":
                !visible.length &&
                layout("AssetPickerDialog.ov-picker-empty", {
                  "ov-picker-empty.content0": (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        filtered || availableOnly
                          ? t("ui.AssetPickerDialog.text.eaab7302")
                          : TABS.find((item) => item.id === tab)?.empty
                      }
                    />
                  ),
                  "ov-picker-empty.content1":
                    filtersActive &&
                    layout("AssetPickerDialog.button6", {
                      "button6.onClick": clearFilters,
                      "button6.content0": t("ui.AssetPickerDialog.text.4bbc4e5f"),
                    }),
                }),
            })}
          </Spin>
        ),
        "div3.content2":
          failures.length > 0 &&
          layout("AssetPickerDialog.ov-picker-failures", {
            "strong.content0": t(
              failures.length === 1 ? "editor.media.addFailures.one" : "editor.media.addFailures.other",
              { count: failures.length },
            ),
            "ul.content0": failures.map((failure) =>
              layout("AssetPickerDialog.li", {
                "li.key": failure.key,
                "li.content0": failure.name,
                "li.content2": failure.error,
              }),
            ),
          }),
        "ov-picker-selected.aria-live": "polite",
        "ov-picker-selected.title": selectedNames.join("、"),
        "ov-picker-selected.content0": t("editor.media.selectionCount", {
          count: selected.length,
          max: MAX_SELECTION,
        }),
        "button7.onClick": onClose,
        "button7.disabled": busy,
        "button7.content0": t("ui.ImageWatermarkEditor.text.4d0b4688"),
        "primary.disabled": busy || !selected.length,
        "primary.onClick": () => void confirm(),
        "primary.content0": busy
          ? t("ui.AssetPickerDialog.text.cd74f096")
          : failures.length
            ? t("ui.AssetPickerDialog.text.5bf7c8fd")
            : t("ui.AssetPickerDialog.text.b56d9ac6"),
      })}
    </Modal>
  );
}
