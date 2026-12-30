import { useCreativeLayout } from '@/app/canvas/CreativeLayout';
import { t } from '@/i18n';
import { Dropdown, type MenuProps } from 'antd';
import { useEffect } from 'react';
import { showErrorMessage } from '../../store/notificationStore';
import { clipExportPresets } from './editorMediaPresentation';

/**
 * 导出菜单由 antd Dropdown 定位：目标分组用 Menu group 同时列出，
 * 不再自己监听 Escape、量尺寸或维护 ResizeObserver。
 */
export function ClipExportMenu({
  anchor,
  project,
  onClose,
  onExport,
}: {
  anchor: { x: number; y: number; top?: number };
  project: unknown;
  onClose: () => void;
  onExport: (options: { target: 'canvas' | 'local'; presetId?: string; format?: 'video' | 'srt' }) => Promise<unknown>;
}) {
  const layout = useCreativeLayout();
  useEffect(() => {
    let timer: number | undefined;
    const onBlur = () => {
      // Older editor plugins don't send a dismissal signal. Focus transfer to
      // their iframe is visible to the host even across origins.
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        let focused = document.activeElement;
        while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
        if (focused instanceof HTMLIFrameElement) onClose();
      });
    };
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.clearTimeout(timer);
    };
  }, [onClose]);
  const run = (options: Parameters<typeof onExport>[0]) => {
    onClose();
    void onExport(options).catch((cause) => {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      showErrorMessage(cause instanceof Error ? cause.message : String(cause));
    });
  };

  const presetItems = (target: 'canvas' | 'local') =>
    clipExportPresets(project).map((preset) => ({
      key: `${target}:${preset.id}`,
      label: layout('ClipExportMenu.clip-export-item', {
        'strong.content0': preset.label,
        'strong.content1': preset.recommended ? t('ui.ClipExportMenu.text.a727b813') : '',
        'span.content0': preset.desc,
      }),
    }));

  const items: MenuProps['items'] = [
    {
      type: 'group',
      label: t('ui.ClipExportMenu.text.dc3c7852'),
      children: presetItems('canvas'),
    },
    {
      type: 'group',
      label: t('ui.ClipExportMenu.text.bbcd1bff'),
      children: presetItems('local'),
    },
    { type: 'divider' },
    { key: 'srt', label: t('ui.ClipExportMenu.text.1e20ec9d') },
  ];

  function onClick({ key }: { key: string }) {
    if (key === 'srt') return run({ target: 'local', format: 'srt' });
    const [target, presetId] = key.split(':');
    run({ target: target as 'canvas' | 'local', presetId: presetId ?? '' });
  }

  return (
    <Dropdown
      open
      autoFocus
      trigger={['click']}
      placement="bottomRight"
      menu={{ items, onClick }}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {layout('ClipExportMenu.clip-export-anchor', {
        // Dropdown skips alignment when a fixed anchor has no measurable size.
        'clip-export-anchor.style': { position: 'fixed', left: anchor.x, top: anchor.y, width: 1, height: 1 },
      })}
    </Dropdown>
  );
}
