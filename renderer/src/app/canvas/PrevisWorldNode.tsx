import { useCreativeLayout, useCreativeState } from "@/app/canvas/CreativeLayout";
import { memo, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getLocale, t } from "@/i18n";
import { CreativeBoundary } from "./CreativeBoundary";
import { creativeBindingEntry } from "../../store/creativePluginStore";
import { showToast } from "../../store/notificationStore";
import { registerPrevisAgentPreview } from "../../services/previsAgentPreview";
import { DIRECTOR_AGENT_ID } from "../../agent/agents/definitions";
import { HarnessChatPanel } from "../agent-chat/HarnessChatPanel";
import { useAgentPets } from "../agent-chat/AgentPet";
import { useAgentPetSurface } from "../agent-chat/AgentPetWorkspace";
import { useWorkbenchSurfaceRoot } from "../layout/workbenchSurface";
import {
  CanvasNodeLabelRootContext,
  type WorkflowNodeData,
  type WorkflowNodeRenderer,
} from "./WorkflowCanvas";
import {
  previsCardSrc,
  previsWorldFrameSrc,
  sendPrevisCardScene,
  subscribePrevisCardReady,
  previsWorldSummary,
  readPrevisScene,
  requestPrevisAgentFrame,
  sendPrevisImages,
  sendPrevisScene,
  sendPrevisSession,
  subscribePrevisWorld,
  type PrevisWorldImageNode,
} from "../adapters/previsBridge";

type IncomingImage = { edgeId: string; nodeId: string; name: string; url: string };

/** The node's saved world-engine scene, or null before the engine has written one. */
export function readNodeScene(node: WorkflowNodeData) {
  const directorData = node.directorData;
  if (!directorData || typeof directorData !== "object" || Array.isArray(directorData)) return null;
  return readPrevisScene((directorData as Record<string, unknown>).scene);
}

function toImageNodes(images: IncomingImage[]): PrevisWorldImageNode[] {
  return images.map((image) => ({ id: image.nodeId, title: image.name, metadata: { url: image.url } }));
}

export const PrevisWorldNode: WorkflowNodeRenderer = (props) => (
  <CreativeBoundary type="threeDDirector">
    <DirectorRuntime {...props} />
  </CreativeBoundary>
);

const DirectorRuntime: WorkflowNodeRenderer = memo(({ node, selected, resizing, inputRevision, actions }) => {
  const layout = useCreativeLayout();
  const labelRoot = useContext(CanvasNodeLabelRootContext);
  const surface = useWorkbenchSurfaceRoot();
  const [incomingImages, setIncomingImages] = useState<IncomingImage[]>([]);
  const [workspace, sendWorkspace] = useCreativeState("workspace");
  const detailOpen = workspace === "detail";
  const [agent, sendAgent] = useCreativeState("agent");
  const agentOpen = agent === "open";
  const { visible: petVisible } = useAgentPets();
  const toggleAgent = useCallback(() => sendAgent("toggle"), [sendAgent]);
  const closeAgent = useCallback(() => sendAgent("close"), [sendAgent]);
  const setAgentPhase = useAgentPetSurface("director", detailOpen && Boolean(surface), {
    expanded: agentOpen,
    onToggle: toggleAgent,
    inset: agentOpen ? 380 : 0,
  });
  const cardEntry = creativeBindingEntry("threeDDirector", "node");
  const workspaceEntry = creativeBindingEntry("threeDDirector", "workspace");
  const scene = readNodeScene(node);
  const summary = previsWorldSummary(scene);
  const miniScene = scene && scene.objects.length > 0 ? scene : null;
  const miniFrameRef = useRef<HTMLIFrameElement>(null);
  const sentMiniRef = useRef<string>("");
  const detailIframeRef = useRef<HTMLIFrameElement>(null);
  const getFrame = useCallback(() => detailIframeRef.current, []);
  useEffect(() => {
    if (detailOpen && surface)
      return registerPrevisAgentPreview(node.id, (request) => requestPrevisAgentFrame(getFrame(), request));
  }, [node.id, detailOpen, surface, getFrame]);

  const sendSession = useCallback(() => {
    sendPrevisSession(detailIframeRef.current, {
      instanceId: node.id,
      scene: readNodeScene(node),
      imageNodes: toImageNodes(incomingImages),
      brandName: "Shotloom",
      locale: getLocale(),
    });
  }, [incomingImages, node]);

  const sendImages = useCallback(() => {
    sendPrevisImages(detailIframeRef.current, toImageNodes(incomingImages));
  }, [incomingImages]);

  useEffect(() => {
    let active = true;
    void actions.getDirectorIncomingImages(node.id).then((images) => {
      if (active) setIncomingImages(images);
    });
    return () => {
      active = false;
    };
  }, [actions, inputRevision, node.id]);

  useEffect(() => {
    if (!selected) sendWorkspace("close");
  }, [selected, sendWorkspace]);

  useEffect(() => {
    if (!detailOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        sendWorkspace("close");
      }
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [detailOpen, sendWorkspace]);

  useEffect(() => {
    sendImages();
  }, [incomingImages, sendImages]);

  // Domain state is mutated in place, so depend on the serialized document, not its identity.
  const sceneJson = JSON.stringify(scene);
  useEffect(() => {
    sendPrevisScene(detailIframeRef.current, scene);
  }, [sceneJson, detailOpen]);

  // The card page posts a handshake once its listener is installed; the scene may have
  // changed between iframe load and that point, so this is the reliable sync point.
  useEffect(
    () =>
      subscribePrevisCardReady(
        () => miniFrameRef.current,
        () => {
          sendPrevisCardScene(miniFrameRef.current, miniScene, getLocale());
          if (miniScene) sentMiniRef.current = `${miniScene.id}:${miniScene.updatedAt}`;
        },
      ),
    [sceneJson],
  );

  // Keep the card's mini viewport in sync with the saved scene; the iframe is lazy and
  // only exists once the scene has at least one object.
  useEffect(() => {
    const frame = miniFrameRef.current;
    if (!frame || !miniScene) return;
    const signature = `${miniScene.id}:${miniScene.updatedAt}`;
    if (sentMiniRef.current === signature) return;
    sentMiniRef.current = signature;
    sendPrevisCardScene(frame, miniScene, getLocale());
  }, [sceneJson]);

  useEffect(() => {
    const unsubscribe = subscribePrevisWorld(getFrame, {
      onReady: () => sendSession(),
      onSceneChanged: (scene, base) => {
        const current = actions.updateDirectorScene(node.id, scene, base);
        if (current !== undefined) sendPrevisScene(getFrame(), current);
      },
      onCaptures: async (captures) => {
        for (const capture of captures) {
          const result = await actions.exportDirectorAsset(
            node.id,
            capture.dataUrl,
            capture.fileName,
            capture.kind,
          );
          if (!result) throw new Error("未能创建导出节点");
        }
      },
      onAddToCanvas: async (capture) => {
        const result = await actions.exportDirectorAsset(
          node.id,
          capture.dataUrl,
          capture.fileName,
          capture.kind,
        );
        if (!result) throw new Error("未能创建导出节点");
        if (capture.renderMode === "beauty" || capture.renderMode === "clay") {
          actions.createDirectorVideo(result.nodeId, capture.fileName, capture.prompt || "");
        }
      },
      onAddPrompt: (title, prompt) => actions.exportDirectorPrompt(node.id, title, prompt),
      onFlush: () => actions.flushDirectorScene(node.id),
      onClose: () => {
        sendWorkspace("close");
      },
      onError: (error) => showToast(error, "error"),
    });
    return unsubscribe;
  }, [actions, getFrame, node, sendSession, sendWorkspace]);

  return (
    <>
      {labelRoot &&
        createPortal(
          layout("PrevisWorldNode.previs-node-label", {
            "previs-node-drag-handle.title": t("ui.previsWorld.dragTitle"),
            "nodrag.aria-label": t("ui.previsWorld.titleLabel"),
            "nodrag.value": String(node.title || t("ui.previsWorld.defaultTitle")),
            "nodrag.onClick": (event: React.MouseEvent) => event.stopPropagation(),
            "nodrag.onChange": (event: React.ChangeEvent<HTMLInputElement>) =>
              actions.update(node.id, {
                title: event.target.value,
                updatedAt: new Date().toISOString(),
              }),
            "previs-node-label.content3":
              selected &&
              layout("PrevisWorldNode.nodrag2", {
                "nodrag2.title": t("ui.previsWorld.delete"),
                "nodrag2.onClick": (event: React.MouseEvent) => {
                  event.stopPropagation();
                  actions.delete(node.id);
                },
              }),
          }),
          labelRoot,
        )}
      {layout("PrevisWorldNode.div2", {
        "div2.className": `previs-node${selected ? " selected" : ""}${resizing ? " resizing" : ""}${detailOpen ? " interacting" : ""}`,
        "div2.onClick": (event: React.MouseEvent) => {
          event.stopPropagation();
          actions.select(node.id);
        },
        "div.className": `previs-node-workspace nopan nowheel${detailOpen ? " nodrag" : ""}`,
        "div.onDoubleClick": (event: React.MouseEvent) => {
          if (detailOpen) return;
          event.stopPropagation();
          actions.select(node.id);
          sendWorkspace("open");
        },
        "previs-card-status.content1": t("ui.previsWorld.cardStatus"),
        "previs-card-title.title": String(node.title || ""),
        "previs-card-title.content0": String(node.title || t("ui.previsWorld.defaultTitle")),
        "previs-card-shot.title": summary?.shotName || t("ui.previsWorld.noShot"),
        "previs-card-shot.content0": summary?.shotName || t("ui.previsWorld.noShot"),
        "previs-card-duration.content1": summary?.shotDuration ?? 0,
        "previs-card-preview.title": t("ui.previsWorld.open"),
        "previs-card-preview.onPointerDown": (event: React.PointerEvent) => event.stopPropagation(),
        "previs-card-preview.onClick": (event: React.MouseEvent) => {
          event.stopPropagation();
          actions.select(node.id);
          sendWorkspace("open");
        },
        "previs-card-preview.content0": miniScene
          ? null
          : layout("PrevisWorldNode.previs-card-empty", {
              "strong.content0": t("ui.previsWorld.emptyTitle"),
              "span2.content0": t("ui.previsWorld.emptyHint"),
            }),
        "previs-card-preview-shell.content1": miniScene && cardEntry ? (
          <iframe
            ref={miniFrameRef}
            className="previs-card-mini"
            title={t("ui.previsWorld.previewLabel")}
            src={previsCardSrc(node.id, getLocale(), cardEntry)}
            onLoad={() => {
              const frame = miniFrameRef.current;
              if (frame) sendPrevisCardScene(frame, miniScene, getLocale());
              sentMiniRef.current = `${miniScene.id}:${miniScene.updatedAt}`;
            }}
          />
        ) : null,
        "previs-card-cta.content1": t("ui.previsWorld.open"),
        "previs-card-stat.title": `${summary?.objects ?? 0} ${t("ui.previsWorld.objectCount")}`,
        "b.content0": summary?.objects ?? 0,
        "span3.content0": t("ui.previsWorld.objectCount"),
        "previs-card-stat2.title": `${summary?.cameras ?? 0} ${t("ui.previsWorld.cameraCount")}`,
        "b2.content0": summary?.cameras ?? 0,
        "span4.content0": t("ui.previsWorld.cameraCount"),
        "previs-card-stat3.title": `${summary?.lights ?? 0} ${t("ui.previsWorld.lightCount")}`,
        "b3.content0": summary?.lights ?? 0,
        "span5.content0": t("ui.previsWorld.lightCount"),
        "previs-card-footer-action.content1": t("ui.previsWorld.doubleClick"),
      })}
      {detailOpen &&
        surface &&
        workspaceEntry &&
        createPortal(
          layout("PrevisWorldNode.previs-detail-backdrop", {
            "previs-detail-backdrop.aria-label": t("ui.previsWorld.detailLabel"),
            "previs-detail-window.content0": (
              <iframe
                ref={detailIframeRef}
                src={previsWorldFrameSrc(node.id, "light", workspaceEntry)}
                title={t("ui.previsWorld.detailLabel")}
                className="previs-detail-frame"
                onLoad={() => sendSession()}
              />
            ),
            "previs-detail-window.content1": agentOpen
              ? layout("PrevisWorldNode.previs-detail-agent", {
                  "previs-detail-agent.aria-label": t("agent.role.director"),
                  "previs-detail-agent.content0": (
                    <HarnessChatPanel
                      agentId={DIRECTOR_AGENT_ID}
                      nodeId={node.id}
                      onClose={closeAgent}
                      onActivityChange={setAgentPhase}
                    />
                  ),
                })
              : !petVisible &&
                layout("PrevisWorldNode.button", {
                  "button.onClick": toggleAgent,
                  "button.content1": t("agent.role.director"),
                }),
          }),
          surface,
        )}
    </>
  );
});
