import { useEffect, useId, useMemo, useState } from 'react';
import { Button, Checkbox, Input, Modal, Select, Tooltip } from 'antd';
import { t } from '@/i18n';
import {
  ENTITY_CARD_CATEGORIES,
  MAX_ENTITY_CARD_REFERENCES,
  entityCardFields,
  entityCardOfAsset,
  normalizeEntityCardCategory,
  type EntityCardCategory,
  type EntityCardReference,
} from '../../domain/asset/EntityCard';
import { assetCategoryFor } from '../../domain/asset/assetCategories';
import {
  createEntityCard,
  entityCardPromptForAsset,
  updateEntityCard,
  type EntityCardPatch,
} from '../../store/entityCardStore';
import { desktopApi } from '../../services/desktopApi';
import { copyFileIntoProjectAssets, registerImportedMaterial } from '../../store/assetStore';
import { store, touchProject } from '../../store/projectStore';
import { showToast } from '../../store/notificationStore';
import { IconSymbol } from './IconSymbol';

type AnyRecord = Record<string, any>;

function EntityCardReferenceThumb({ materialId }: { materialId: string }) {
  const material = (store.project.materials || []).find((item: AnyRecord) => String(item.id) === materialId);
  const path = String(material?.path || material?.filePath || '');
  const [src, setSrc] = useState('');
  useEffect(() => {
    let active = true;
    if (!path) return;
    void (async () => {
      try {
        const buffer = await desktopApi.file.readArrayBuffer(path);
        if (!active) return;
        const blob = new Blob([buffer], { type: String(material?.mimeType || 'image/png') });
        setSrc(URL.createObjectURL(blob));
      } catch {
        /* preview unavailable */
      }
    })();
    return () => {
      active = false;
      if (src) URL.revokeObjectURL(src);
    };
  }, [path, material?.mimeType]);
  return src ? (
    <img src={src} alt="" />
  ) : (
    <span className="entity-card-thumb-placeholder">
      <IconSymbol name="image" />
    </span>
  );
}

const categoryIcon: Record<EntityCardCategory, 'user' | 'pin' | 'box'> = {
  character: 'user',
  scene: 'pin',
  prop: 'box',
};

/**
 * 主体卡编辑弹窗：角色 / 场景 / 道具的设定、多角度参考图与版本控制。
 * 用户随时可直接编辑；「允许 Agent 自动修改」默认关闭。
 */
export function EntityCardModal({
  open,
  assetId,
  initialCategory,
  initialMaterialId,
  initialName,
  onClose,
  onSaved,
}: {
  open: boolean;
  assetId?: string;
  initialCategory?: EntityCardCategory;
  initialMaterialId?: string;
  initialName?: string;
  onClose: () => void;
  onSaved?: (assetId: string) => void;
}) {
  const asset = useMemo(
    () =>
      assetId ? (store.project.assets || []).find((item: AnyRecord) => String(item.id) === assetId) || null : null,
    [assetId, open],
  );
  const existing = entityCardOfAsset(asset);
  const [name, setName] = useState('');
  const [category, setCategory] = useState<EntityCardCategory>('character');
  const [definition, setDefinition] = useState<Record<string, string>>({});
  const [references, setReferences] = useState<EntityCardReference[]>([]);
  const [allowAgentEdit, setAllowAgentEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const nameId = useId();

  useEffect(() => {
    if (!open) return;
    setName(String(asset?.name || initialName || ''));
    const nextCategory = existing?.category || initialCategory || entityCardCategoryForAsset(asset) || 'character';
    setCategory(nextCategory);
    setDefinition(
      Object.fromEntries(
        Object.entries(existing?.definition || {}).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      ),
    );
    setReferences(
      existing?.references?.length
        ? existing.references.map((item) => ({ ...item }))
        : initialMaterialId
          ? [{ materialId: initialMaterialId, role: 'primary' }]
          : [],
    );
    setAllowAgentEdit(existing?.allowAgentEdit === true);
  }, [open, assetId, initialMaterialId]);

  function entityCardCategoryForAsset(value: AnyRecord | null): EntityCardCategory | null {
    if (!value) return null;
    const purpose = assetCategoryFor(value.category).purpose;
    return purpose === 'character' || purpose === 'scene' || purpose === 'prop' ? purpose : null;
  }

  function setField(key: string, value: string) {
    setDefinition((current) => ({ ...current, [key]: value }));
  }

  async function addReferences() {
    const picked = await desktopApi.file.pickResource('image');
    if (!picked) return;
    const file = await copyFileIntoProjectAssets(picked as AnyRecord);
    const path = String((file as AnyRecord).path || (file as AnyRecord).filePath || '');
    if (!path) return;
    const registered = registerImportedMaterial(file as AnyRecord, {
      resourceType: 'image',
      nodeType: 'imageGeneration',
    });
    const materialId = String(registered.material.id);
    setReferences((current) =>
      current.length >= MAX_ENTITY_CARD_REFERENCES || current.some((item) => item.materialId === materialId)
        ? current
        : [...current, { materialId, role: current.length ? 'reference' : 'primary' }],
    );
  }

  function makePrimary(materialId: string) {
    setReferences((current) => [
      ...current.filter((item) => item.materialId === materialId).map((item) => ({ ...item, role: 'primary' })),
      ...current
        .filter((item) => item.materialId !== materialId)
        .map((item, index) => ({ ...item, role: index === 0 ? 'reference' : item.role })),
    ]);
  }

  function removeReference(materialId: string) {
    setReferences((current) => {
      const next = current.filter((item) => item.materialId !== materialId);
      return next.map((item, index) => (index === 0 ? { ...item, role: 'primary' } : item));
    });
  }

  async function save() {
    const trimmed = name.trim();
    if (!trimmed) {
      showToast(t('entityCard.nameRequired'));
      return;
    }
    setBusy(true);
    try {
      const patch: EntityCardPatch = {
        name: trimmed,
        category,
        definition,
        references,
        allowAgentEdit,
      };
      let id = assetId || '';
      if (id) updateEntityCard(id, patch, { actor: 'user' });
      else id = String(createEntityCard({ name: trimmed, category, references, definition, allowAgentEdit }).id);
      onSaved?.(id);
      onClose();
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
      touchProject();
    }
  }

  const fields = entityCardFields(category);
  return (
    <Modal
      open={open}
      centered
      width={720}
      title={t(assetId ? 'entityCard.editTitle' : 'entityCard.createTitle')}
      okText={t('entityCard.save')}
      cancelText={t('entityCard.cancel')}
      confirmLoading={busy}
      onCancel={onClose}
      onOk={() => void save()}
    >
      <div className="entity-card-editor">
        <div className="entity-card-editor-row">
          <label htmlFor={nameId}>{t('entityCard.name')}</label>
          <Input
            id={nameId}
            value={name}
            placeholder={t('entityCard.namePlaceholder')}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="entity-card-editor-row">
          <span>{t('entityCard.category')}</span>
          <Select
            value={category}
            onChange={(value) => setCategory(normalizeEntityCardCategory(value))}
            options={ENTITY_CARD_CATEGORIES.map((item) => ({
              value: item,
              label: (
                <span className="entity-card-category-option">
                  <IconSymbol name={categoryIcon[item]} />
                  {t(`assets.purpose.${item}`)}
                </span>
              ),
            }))}
          />
        </div>

        <section className="entity-card-editor-section">
          <header>
            <strong>{t('entityCard.references')}</strong>
            <span>{t('entityCard.referencesHint', { count: references.length, max: MAX_ENTITY_CARD_REFERENCES })}</span>
          </header>
          <div className="entity-card-reference-grid">
            {references.map((reference, index) => (
              <div key={reference.materialId} className={`entity-card-reference${index === 0 ? ' is-primary' : ''}`}>
                <EntityCardReferenceThumb materialId={reference.materialId} />
                <span className="entity-card-reference-role">
                  {index === 0 ? t('entityCard.primaryReference') : t('entityCard.referenceN', { index: index + 1 })}
                </span>
                <div className="entity-card-reference-actions">
                  {index > 0 && (
                    <Tooltip title={t('entityCard.makePrimary')}>
                      <Button size="small" type="text" onClick={() => makePrimary(reference.materialId)}>
                        {t('entityCard.primary')}
                      </Button>
                    </Tooltip>
                  )}
                  <Button size="small" type="text" danger onClick={() => removeReference(reference.materialId)}>
                    {t('entityCard.removeReference')}
                  </Button>
                </div>
              </div>
            ))}
            {references.length < MAX_ENTITY_CARD_REFERENCES && (
              <button type="button" className="entity-card-reference-add" onClick={() => void addReferences()}>
                <IconSymbol name="plus" />
                <span>{t('entityCard.addReference')}</span>
              </button>
            )}
          </div>
        </section>

        <section className="entity-card-editor-section">
          <header>
            <strong>{t('entityCard.definition')}</strong>
          </header>
          {fields.map((field) => (
            <div className="entity-card-editor-row" key={field.key}>
              <label>{t(field.labelKey)}</label>
              {field.multiline ? (
                <Input.TextArea
                  value={definition[field.key] || ''}
                  rows={2}
                  autoSize={{ minRows: 2, maxRows: 6 }}
                  onChange={(event) => setField(field.key, event.target.value)}
                />
              ) : (
                <Input
                  value={definition[field.key] || ''}
                  onChange={(event) => setField(field.key, event.target.value)}
                />
              )}
            </div>
          ))}
          {asset && entityCardPromptForAsset(String(asset.id)) && (
            <p className="entity-card-prompt-preview">{t('entityCard.promptPreviewHint')}</p>
          )}
        </section>

        <section className="entity-card-editor-section entity-card-editor-agent">
          <Checkbox checked={allowAgentEdit} onChange={(event) => setAllowAgentEdit(event.target.checked)}>
            {t('entityCard.allowAgentEdit')}
          </Checkbox>
          <span>{t('entityCard.allowAgentEditHint')}</span>
        </section>
      </div>
    </Modal>
  );
}
