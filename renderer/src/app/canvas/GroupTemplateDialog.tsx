import { useEffect, useMemo, useState } from 'react';
import { Button, Empty, Modal } from 'antd';
import { t } from '@/i18n';
import type { CanvasGroupTemplate } from '../../domain/graph/GroupTemplate';
import {
  importGroupTemplateFromFile,
  insertGroupTemplateAt,
  templateSummary,
} from '../../services/groupTemplateService';
import { groupTemplatesStore, loadGlobalGroupTemplates, removeGroupTemplate } from '../../store/groupTemplateStore';
import { subscribeDomain, getDomainRevision } from '../../store/domainReactivity';
import { useSyncExternalStore } from 'react';
import { showToast } from '../../store/notificationStore';
import { IconSymbol } from '../components/IconSymbol';

function formatTime(value: string) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
}

/** 分组模板库：查看跨项目保存的分组模板，插入当前画布或从分享文件导入。 */
export function GroupTemplateDialog({
  open,
  position,
  onClose,
  onInserted,
}: {
  open: boolean;
  position: { x: number; y: number };
  onClose: () => void;
  onInserted?: (sectionId: string) => void;
}) {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) void loadGlobalGroupTemplates();
  }, [open]);
  const templates = useMemo(
    () => [...groupTemplatesStore.templates].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [groupTemplatesStore.templates],
  );

  function insert(template: CanvasGroupTemplate) {
    const result = insertGroupTemplateAt(template, position);
    showToast(t('canvas.template.inserted', { name: template.title || t('canvas.template.untitled') }));
    onInserted?.(result.sectionId);
    onClose();
  }

  async function importFile() {
    setBusy(true);
    try {
      await importGroupTemplateFromFile();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      centered
      width={760}
      title={t('canvas.template.libraryTitle')}
      footer={
        <div className="group-template-footer">
          <Button icon={<IconSymbol name="upload" />} loading={busy} onClick={() => void importFile()}>
            {t('canvas.template.importFile')}
          </Button>
          <Button onClick={onClose}>{t('canvas.template.close')}</Button>
        </div>
      }
      onCancel={onClose}
    >
      {!templates.length ? (
        <Empty description={t('canvas.template.empty')} />
      ) : (
        <div className="group-template-list">
          {templates.map((template) => {
            const summary = templateSummary(template);
            return (
              <article key={template.id} className="group-template-card">
                <div className="group-template-card-head">
                  <strong>{template.title || t('canvas.template.untitled')}</strong>
                  <small>{formatTime(summary.updatedAt)}</small>
                </div>
                {template.description && <p>{template.description}</p>}
                <div className="group-template-card-meta">
                  <span>{t('canvas.template.metaNodes', { count: summary.nodes })}</span>
                  <span>{t('canvas.template.metaConnections', { count: summary.connections })}</span>
                  <span>{t('canvas.template.metaSlots', { count: summary.slots })}</span>
                </div>
                <footer>
                  <Button type="primary" size="small" onClick={() => insert(template)}>
                    {t('canvas.template.insert')}
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      void removeGroupTemplate(template.id)
                        .then((removed) => {
                          if (removed) showToast(t('canvas.template.removed'));
                        })
                        .catch((cause: unknown) => showToast(String(cause)));
                    }}
                  >
                    {t('canvas.template.remove')}
                  </Button>
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
