import { useMemo, useState } from 'react';
import { Checkbox, Segmented } from 'antd';
import { t } from '@/i18n';
import {
  buildCanvasOutline,
  outlineItemCount,
  type CanvasOutlineItem,
  type CanvasOutlineMode,
} from '../../domain/graph/CanvasOutline';
import { useMediaPreviewCache } from './useMediaPreviewCache';
import { IconSymbol } from '../components/IconSymbol';
import { SearchInput } from '../components/SearchInput';
import type { WorkflowNodeData } from './WorkflowCanvas';

function OutlineThumb({ item }: { item: CanvasOutlineItem }) {
  const thumbnail = item.thumbnail;
  const { url } = useMediaPreviewCache({
    path: thumbnail?.path || '',
    kind: thumbnail?.kind || 'image',
    maxSize: 96,
    revision: thumbnail?.revision || item.nodeId,
    fallbackUrl: thumbnail?.previewUrl || '',
    enabled: Boolean(thumbnail),
  });
  if (!thumbnail || !url) {
    return (
      <span className="canvas-outline-thumb" aria-hidden="true">
        <IconSymbol
          name={
            item.kind === 'video'
              ? 'film'
              : item.kind === 'audio'
                ? 'waveform'
                : item.kind === 'image'
                  ? 'image'
                  : 'file'
          }
        />
      </span>
    );
  }
  return (
    <span className="canvas-outline-thumb" aria-hidden="true">
      {thumbnail.kind === 'video' ? (
        <video src={url} muted playsInline preload="metadata" />
      ) : thumbnail.kind === 'image' ? (
        <img src={url} alt="" loading="lazy" />
      ) : (
        <IconSymbol name="waveform" />
      )}
    </span>
  );
}

/**
 * 画布节点大纲：按分区 / 类型分组、可筛选、点击聚焦，可多选并一键引用到助手。
 * 面板只消费画布快照，不修改节点状态。
 */
export function CanvasOutlinePanel({
  nodes,
  selectedIds,
  onLocate,
  onSelectMany,
  onReference,
  onClose,
}: {
  nodes: WorkflowNodeData[];
  selectedIds: string[];
  onLocate: (nodeId: string) => void;
  onSelectMany: (nodeIds: string[]) => void;
  onReference?: ((nodeId: string) => void) | undefined;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<CanvasOutlineMode>('group');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const sections = useMemo(
    () =>
      new Map(nodes.filter((node) => node.type === 'canvasSection').map((node) => [node.id, String(node.title || '')])),
    [nodes],
  );
  const groups = useMemo(
    () => buildCanvasOutline(nodes as never, { mode, query, sectionTitleById: sections }),
    [nodes, mode, query, sections],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const total = outlineItemCount(groups);

  function toggleChecked(nodeId: string) {
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }

  function toggleAll(items: CanvasOutlineItem[]) {
    setChecked((current) => {
      const next = new Set(current);
      const allChecked = items.length > 0 && items.every((item) => next.has(item.nodeId));
      for (const item of items) {
        if (allChecked) next.delete(item.nodeId);
        else next.add(item.nodeId);
      }
      return next;
    });
  }

  return (
    <aside
      className="canvas-outline-panel"
      aria-label={t('canvas.outline.title')}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <header className="canvas-outline-head">
        <strong>{t('canvas.outline.title')}</strong>
        <button
          type="button"
          aria-label={t('canvas.outline.close')}
          title={t('canvas.outline.close')}
          onClick={onClose}
        >
          <IconSymbol name="x" />
        </button>
      </header>
      <div className="canvas-outline-controls">
        <Segmented
          block
          value={mode}
          onChange={(value) => setMode(value as CanvasOutlineMode)}
          options={[
            { value: 'group', label: t('canvas.outline.modeGroup') },
            { value: 'type', label: t('canvas.outline.modeType') },
          ]}
        />
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder={t('canvas.outline.search')}
          ariaLabel={t('canvas.outline.search')}
        />
      </div>
      <div className="canvas-outline-summary">
        <span>{t('canvas.outline.total', { count: total })}</span>
        {checked.size > 0 && (
          <div className="canvas-outline-batch">
            <button type="button" onClick={() => onSelectMany([...checked])}>
              {t('canvas.outline.selectChecked', { count: checked.size })}
            </button>
            {onReference && (
              <button
                type="button"
                onClick={() => {
                  for (const id of checked) onReference(id);
                  setChecked(new Set());
                }}
              >
                {t('canvas.outline.referenceChecked')}
              </button>
            )}
            <button type="button" onClick={() => setChecked(new Set())}>
              {t('canvas.outline.clear')}
            </button>
          </div>
        )}
      </div>
      <div className="canvas-outline-groups">
        {groups.length === 0 ? (
          <p className="canvas-outline-empty">{t('canvas.outline.empty')}</p>
        ) : (
          groups.map((group) => {
            const isCollapsed = collapsed.has(group.id);
            return (
              <section className="canvas-outline-group" key={group.id}>
                <header className="canvas-outline-group-head">
                  <button
                    type="button"
                    className="canvas-outline-group-toggle"
                    aria-expanded={!isCollapsed}
                    onClick={() =>
                      setCollapsed((current) => {
                        const next = new Set(current);
                        if (next.has(group.id)) next.delete(group.id);
                        else next.add(group.id);
                        return next;
                      })
                    }
                  >
                    <IconSymbol name={isCollapsed ? 'chevron-right' : 'chevron-down'} />
                    <span>{group.label}</span>
                    <small>{group.count}</small>
                  </button>
                  {group.items.length > 0 && (
                    <button
                      type="button"
                      className="canvas-outline-group-check"
                      aria-label={t('canvas.outline.checkGroup', { label: group.label })}
                      title={t('canvas.outline.checkGroup', { label: group.label })}
                      onClick={() => toggleAll(group.items)}
                    >
                      <IconSymbol name="check" />
                    </button>
                  )}
                </header>
                {!isCollapsed && (
                  <div className="canvas-outline-items">
                    {group.items.map((item) => (
                      <div
                        key={item.nodeId}
                        className={`canvas-outline-item${selectedSet.has(item.nodeId) ? ' is-selected' : ''}`}
                      >
                        <Checkbox
                          className="canvas-outline-check"
                          aria-label={t('canvas.outline.check', { title: item.title })}
                          checked={checked.has(item.nodeId)}
                          onChange={() => toggleChecked(item.nodeId)}
                        />
                        <button
                          type="button"
                          className="canvas-outline-item-button"
                          title={`${item.title} · ${item.subtitle}`}
                          onClick={(event) => {
                            if (event.metaKey || event.ctrlKey || event.shiftKey) toggleChecked(item.nodeId);
                            else onLocate(item.nodeId);
                          }}
                        >
                          <OutlineThumb item={item} />
                          <span className="canvas-outline-item-copy">
                            <strong>{item.title}</strong>
                            <small>{item.subtitle}</small>
                          </span>
                        </button>
                        {onReference && (
                          <button
                            type="button"
                            className="canvas-outline-reference"
                            title={t('canvas.outline.reference', { title: item.title })}
                            aria-label={t('canvas.outline.reference', { title: item.title })}
                            onClick={() => onReference(item.nodeId)}
                          >
                            <IconSymbol name="chat" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })
        )}
      </div>
    </aside>
  );
}
