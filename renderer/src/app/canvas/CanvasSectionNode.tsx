import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { Spin } from 'antd';
import { store } from '@/store/projectStore';
import { subscribeDomain, getDomainRevision } from '@/store/domainReactivity';
import { isActiveTaskStatus, statusLabel } from '@/domain/tasks/TaskStatus';
import { NodeResizer } from '@xyflow/react';
import { t } from '@/i18n';
import type { WorkflowNodeActions, WorkflowNodeData } from './WorkflowCanvas';
import { canvasSectionMembers } from '../../domain/graph/CanvasSections.ts';
import { canvasNodeDimensions } from '../../domain/graph/CanvasNodeDimensions.ts';
import { IconSymbol } from '../components/IconSymbol';
import { createStemClip } from '../adapters/canvas/videoEditorActions';

export type SectionDragFeedback = 'join' | 'inside' | 'leave' | 'joined';
export const CanvasSectionNodesContext = createContext<WorkflowNodeData[]>([]);
export const SectionDragFeedbackContext = createContext<ReadonlyMap<string, SectionDragFeedback>>(new Map());

function LayerTaskStatus({ taskId, sectionId }: { taskId: string; sectionId: string }) {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const task = store.project.tasks.find((item) => item.id === taskId);
  if (!task || task.layerSectionId !== sectionId || task.status === 'completed') return null;
  const busy = isActiveTaskStatus(task.status);
  const progress = task.progress ?? 0;
  return (
    <div className="canvas-layer-task-status" role="status">
      {busy && <Spin size="large" />}
      <strong>
        {task.status === 'running'
          ? (task.requestPayload?.processingContract?.capability?.view?.pending ?? statusLabel(task.status))
          : statusLabel(task.status)}
      </strong>
      {busy && progress > 0 && progress < 100 && <span>{progress}%</span>}
      {!busy && task.error && <span>{String(task.error)}</span>}
    </div>
  );
}

/** A section keeps its content together without generation controls or graph ports. */
export function CanvasSectionNode({
  node,
  selected,
  dragging,
  actions,
}: {
  node: WorkflowNodeData;
  selected: boolean;
  dragging?: boolean;
  actions: WorkflowNodeActions;
}) {
  const nodes = useContext(CanvasSectionNodesContext);
  const members = canvasSectionMembers(node, nodes);
  const collapsed = node.canvasSectionCollapsed === true;
  const feedback = useContext(SectionDragFeedbackContext).get(node.id);
  const hint =
    feedback === 'join'
      ? t('canvas.section.dropJoin')
      : feedback === 'inside'
        ? t('canvas.section.dropInside')
        : feedback === 'leave'
          ? t('canvas.section.dropLeave')
          : feedback === 'joined'
            ? t('canvas.section.dropJoined')
            : '';
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(node.title || '');
  useEffect(() => {
    if (!editing) setTitle(node.title || '');
  }, [node.title, editing]);
  const commit = () => {
    const next = title.trim() || t('canvas.section.default');
    if (next !== node.title) actions.update(node.id, { title: next });
    setEditing(false);
  };
  const runnableCount = members.filter((member) => /Generation$/.test(member.type)).length;

  return (
    <>
      {!collapsed && (
        <NodeResizer
          isVisible={selected}
          minWidth={Math.max(
            240,
            ...(node.canvasSectionAutoLayout ? members.map((member) => canvasNodeDimensions(member).width + 64) : []),
          )}
          minHeight={160}
          shouldResize={(_event, size) =>
            node.canvasSectionAutoLayout === true ||
            members.every((member) => {
              const bounds = canvasNodeDimensions(member);
              return (
                (Number(member.x) || 0) >= size.x + 32 &&
                (Number(member.y) || 0) >= size.y + 56 &&
                (Number(member.x) || 0) + bounds.width <= size.x + size.width - 32 &&
                (Number(member.y) || 0) + bounds.height <= size.y + size.height - 32
              );
            })
          }
          handleClassName="canvas-node-resize-handle canvas-section-resize nodrag"
          lineClassName="canvas-node-resize-line canvas-section-resize-line"
          onResizeEnd={(_event, size) =>
            actions.update(node.id, {
              x: Math.round(size.x),
              y: Math.round(size.y),
              canvasWidth: Math.round(size.width),
              canvasHeight: Math.round(size.height),
            })
          }
        />
      )}
      <div
        className={`canvas-section${selected ? ' is-selected' : ''}${dragging ? ' is-dragging' : ''}${
          collapsed ? ' is-collapsed' : ''
        }`}
        data-drop-state={collapsed ? undefined : feedback}
      >
        <div
          className="canvas-section-surface"
          title={t(collapsed ? 'canvas.section.expandHint' : 'canvas.section.moveHint')}
          onDoubleClick={collapsed ? () => actions.update(node.id, { canvasSectionCollapsed: false }) : undefined}
        />
        {collapsed ? (
          <div className="canvas-section-cover">
            <div className="canvas-section-cover-stack" aria-hidden="true" />
            <div className="canvas-section-cover-body">
              <span className="canvas-section-cover-kicker">
                {t('canvas.section.collapsedKicker', { count: members.length })}
              </span>
              <strong className="canvas-section-cover-title">{node.title || t('canvas.section.default')}</strong>
              <div
                className="canvas-section-cover-actions nodrag nopan"
                onDoubleClick={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  title={t('canvas.section.runHint')}
                  aria-label={t('canvas.section.run')}
                  disabled={!runnableCount}
                  onClick={(event) => {
                    event.stopPropagation();
                    actions.runSection?.(node.id);
                  }}
                >
                  <IconSymbol name="play" />
                  <span>{t('canvas.section.run')}</span>
                </button>
                <button
                  type="button"
                  title={t('canvas.section.expandHint')}
                  aria-label={t('canvas.section.expand')}
                  onClick={(event) => {
                    event.stopPropagation();
                    actions.update(node.id, { canvasSectionCollapsed: false });
                  }}
                >
                  <IconSymbol name="maximize" />
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            {node.creativeTask && (
              <div className="canvas-layer-task-status" role="status">
                {node.creativeTask.status === 'running' && <Spin size="large" />}
                <strong>{node.creativeTask.label}</strong>
                {node.creativeTask.status === 'failed' && node.creativeTask.error && (
                  <span>{node.creativeTask.error}</span>
                )}
              </div>
            )}
            {typeof node.layerTaskId === 'string' && <LayerTaskStatus taskId={node.layerTaskId} sectionId={node.id} />}
            <span className="canvas-section-drop-hint" role="status" aria-live="polite">
              {feedback === 'joined' && <IconSymbol name="check" />}
              {hint}
            </span>
            <div className="canvas-section-heading" onDoubleClick={() => setEditing(true)}>
              {editing ? (
                <input
                  className="nodrag nopan"
                  autoFocus
                  value={title}
                  aria-label={t('canvas.section.rename')}
                  onFocus={(event) => event.target.select()}
                  onChange={(event) => setTitle(event.target.value)}
                  onBlur={commit}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') event.currentTarget.blur();
                    if (event.key === 'Escape') {
                      setTitle(node.title || '');
                      setEditing(false);
                    }
                  }}
                />
              ) : (
                <span className="canvas-section-title" title={t('canvas.section.renameHint')}>
                  {node.title || t('canvas.section.default')}
                </span>
              )}
              <div className="canvas-section-actions nodrag nopan" onDoubleClick={(event) => event.stopPropagation()}>
                {node.stemTaskId && members.some((member) => member.type === 'audioGeneration') ? (
                  <button
                    type="button"
                    title={t('stems.edit')}
                    aria-label={t('stems.edit')}
                    onClick={() => void createStemClip(node.id)}
                  >
                    <IconSymbol name="scissors" />
                  </button>
                ) : null}
                <button
                  type="button"
                  title={t('canvas.section.runHint')}
                  aria-label={t('canvas.section.run')}
                  disabled={!runnableCount}
                  onClick={() => actions.runSection?.(node.id)}
                >
                  <IconSymbol name="play" />
                </button>
                <button
                  type="button"
                  title={t('canvas.section.collapseHint')}
                  aria-label={t('canvas.section.collapse')}
                  onClick={() => actions.update(node.id, { canvasSectionCollapsed: true })}
                >
                  <IconSymbol name="chevron-down" />
                </button>
                <button
                  type="button"
                  title={t('canvas.section.templateHint')}
                  aria-label={t('canvas.section.saveTemplate')}
                  onClick={() => actions.saveSectionTemplate?.(node.id)}
                >
                  <IconSymbol name="archive" />
                </button>
                <button
                  type="button"
                  title={t('canvas.section.exportTemplateHint')}
                  aria-label={t('canvas.section.exportTemplate')}
                  onClick={() => actions.exportSectionTemplate?.(node.id)}
                >
                  <IconSymbol name="download" />
                </button>
                <button
                  type="button"
                  title={t('canvas.section.arrangeHint')}
                  aria-label={t('canvas.section.arrange')}
                  onClick={() => actions.arrangeSection?.(node.id)}
                >
                  <IconSymbol name="grid" />
                </button>
                <button
                  type="button"
                  title={t('canvas.section.autoArrangeHint')}
                  aria-label={t('canvas.section.autoArrange')}
                  aria-pressed={node.canvasSectionAutoLayout === true}
                  onClick={() => actions.update(node.id, { canvasSectionAutoLayout: !node.canvasSectionAutoLayout })}
                >
                  <IconSymbol name="refresh" />
                </button>
                <button
                  type="button"
                  title={t('canvas.section.selectContents')}
                  aria-label={t('canvas.section.selectContents')}
                  onClick={() => actions.selectSectionContents?.(node.id)}
                >
                  <IconSymbol name="layers" />
                </button>
                <button
                  type="button"
                  title={t('canvas.section.remove')}
                  aria-label={t('canvas.section.remove')}
                  onClick={() => actions.delete(node.id)}
                >
                  <IconSymbol name="x" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}
