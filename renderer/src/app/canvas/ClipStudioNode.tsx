import { useCreativeLayout, useCreativeState } from "@/app/canvas/CreativeLayout";
import { t } from "@/i18n";
import { editorLocalMedia } from "../editor/editorLocalMedia";
import { memo, useContext, useMemo } from "react";
import { createPortal } from "react-dom";
import { useStore } from "@xyflow/react";
import { store, touchProject } from "../../store/projectStore";
import { getAgentProjectFenceKey } from "../../services/agentProjectIdentity";
import { VideoEditorWorkspace } from "../editor/VideoEditorWorkspace";
import { CreativeBoundary } from "./CreativeBoundary";
import { IconSymbol } from "../components/IconSymbol";
import { CanvasNodeLabelRootContext, type WorkflowNodeRenderer } from "./WorkflowCanvas";

/** One stable native timeline per node; selection only toggles the floating preview. */
export const ClipStudioNode: WorkflowNodeRenderer = (props) => (
  <CreativeBoundary type="clipStudio">
    <ClipSession {...props} />
  </CreativeBoundary>
);

const ClipSession: WorkflowNodeRenderer = memo(({ node, selected, actions }) => {
  const layout = useCreativeLayout();
  const dragging = useStore((state) => Boolean(state.nodeLookup.get(node.id)?.dragging));
  const labelRoot = useContext(CanvasNodeLabelRootContext);
  const [timeline, send] = useCreativeState("timeline");
  const expanded = timeline === "expanded";
  const owner = store.project;
  const controller = useMemo(
    () => ({
      ...editorLocalMedia,
      persist(project: Record<string, unknown>) {
        if (store.project !== owner) return;
        const target = owner.nodes.find((item: any) => item.id === node.id);
        if (!target) return;
        target.videoEditProject = project;
        touchProject({ sessionDelay: 300, coalesceSession: true });
      },
      activate() {
        actions.select(node.id);
      },
      close() {
        if (expanded) send("close");
        else actions.select("");
      },
      expand() {
        send("expand");
      },
    }),
    [actions, expanded, node.id, owner, send],
  );
  return layout("ClipStudioNode.div", {
    "div.className": `clip-studio-node${selected ? " selected" : ""}`,
    "div.data-clip-node-id": node.id,
    "div.content0":
      labelRoot &&
      createPortal(
        <div className="work-node-kicker clip-studio-node-kicker">
          <i
            className="clip-studio-drag-handle"
            title={t("ui.ClipStudioNode.dragTitle")}
            aria-hidden="true"
          />
          <IconSymbol className="work-node-type-icon" name="scissors" aria-hidden="true" />
          <span>{String(node.title || t("ui.videoEditorActions.text.801f1d23"))}</span>
          {selected && (
            <button
              type="button"
              className="clip-studio-delete nodrag"
              title={t("ui.ClipStudioNode.deleteTitle")}
              aria-label={t("ui.ClipStudioNode.deleteTitle")}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                actions.delete(node.id);
              }}
            >
              <IconSymbol name="trash" aria-hidden="true" />
            </button>
          )}
        </div>,
        labelRoot,
      ),
    "clip-studio-placeholder.content0": t("ui.ClipStudioNode.text.f46bb8e2"),
    "div.content2": (
      <VideoEditorWorkspace
        key={getAgentProjectFenceKey()}
        nodeId={node.id}
        expanded={expanded}
        canvasNode
        selected={selected && !dragging}
        title={String(node.title || t("ui.videoEditorActions.text.801f1d23"))}
        project={node.videoEditProject as Record<string, unknown>}
        controller={controller}
        agentPanel
      />
    ),
  });
});
