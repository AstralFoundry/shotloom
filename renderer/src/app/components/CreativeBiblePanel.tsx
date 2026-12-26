import { useState } from 'react';
import { Button, Input } from 'antd';
import { t } from '@/i18n';
import { creativeBible, syncCreativeBibleToEntityCards, updateCreativeBible } from '../../store/entityCardStore';
import { showToast } from '../../store/notificationStore';
import { IconSymbol } from './IconSymbol';

/** 项目级创作设定集：全局画风、色彩与制作规则，可同步到尚未填写一致性约束的主体卡。 */
export function CreativeBiblePanel() {
  const current = creativeBible();
  const [draft, setDraft] = useState({ style: current.style, color: current.color, notes: current.notes });
  const dirty = draft.style !== current.style || draft.color !== current.color || draft.notes !== current.notes;

  function save() {
    updateCreativeBible(draft);
    showToast(t('creativeBible.saved'));
  }

  function sync() {
    const count = syncCreativeBibleToEntityCards();
    showToast(count ? t('creativeBible.synced', { count }) : t('creativeBible.syncNothing'));
  }

  return (
    <section className="creative-bible-panel" aria-label={t('creativeBible.title')}>
      <header>
        <div>
          <strong>{t('creativeBible.title')}</strong>
          <span>{t('creativeBible.hint')}</span>
        </div>
        <div className="creative-bible-actions">
          <Button size="small" disabled={!dirty} icon={<IconSymbol name="check" />} onClick={save}>
            {t('creativeBible.save')}
          </Button>
          <Button size="small" icon={<IconSymbol name="refresh" />} onClick={sync}>
            {t('creativeBible.syncCards')}
          </Button>
        </div>
      </header>
      <div className="creative-bible-fields">
        <label>
          <span>{t('creativeBible.field.style')}</span>
          <Input value={draft.style} onChange={(event) => setDraft({ ...draft, style: event.target.value })} />
        </label>
        <label>
          <span>{t('creativeBible.field.color')}</span>
          <Input value={draft.color} onChange={(event) => setDraft({ ...draft, color: event.target.value })} />
        </label>
        <label className="creative-bible-notes">
          <span>{t('creativeBible.field.notes')}</span>
          <Input.TextArea
            value={draft.notes}
            autoSize={{ minRows: 2, maxRows: 4 }}
            onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
          />
        </label>
      </div>
    </section>
  );
}
