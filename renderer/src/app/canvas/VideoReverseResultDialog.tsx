import { useState } from 'react';
import { Alert, App, Button, Descriptions, Empty, Input, Modal, Space, Table, Tabs } from 'antd';
import { parseVideoReverseFacts, reverseShotTime } from '@/domain/graph/VideoReverseFacts';
import { t } from '@/i18n';
import { createStoryboardFromVideoReverse, saveVideoReverseStyle } from '../adapters/canvas/videoReversePromptActions';
import { useWorkbenchSurfaceRoot } from '../layout/workbenchSurface';
import './VideoReverseResultDialog.css';

export function VideoReverseResultDialog({ nodeId, content, onClose }: {
  nodeId: string;
  content: string;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const surface = useWorkbenchSurfaceRoot();
  const [tab, setTab] = useState('video');
  const [styleName, setStyleName] = useState(t('videoReverse.styleDNA'));
  const [saving, setSaving] = useState(false);
  const facts = parseVideoReverseFacts(content);
  const json = facts ? JSON.stringify(facts, null, 2) : content;
  const block = (value: string) => value
    ? <pre className="video-reverse-result-text" tabIndex={0}>{value}</pre>
    : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('videoReverse.empty')} />;
  const styleItems = facts ? [
    { key: 'palette', label: t('videoReverse.palette'), children: facts.style.palette },
    { key: 'lighting', label: t('videoReverse.lighting'), children: facts.style.lighting },
    { key: 'texture', label: t('videoReverse.texture'), children: facts.style.texture },
    { key: 'composition', label: t('videoReverse.composition'), children: facts.style.composition },
    { key: 'camera', label: t('videoReverse.camera'), children: facts.style.camera },
    { key: 'editing', label: t('videoReverse.editing'), children: facts.style.editing },
  ].filter(({ children }) => children) : [];
  const copyValue = !facts ? content : tab === 'video' ? facts.videoPrompt
    : tab === 'frame' ? [facts.openingFramePrompt, facts.videoPrompt].filter(Boolean).join('\n\n')
    : tab === 'style' ? facts.style.prompt : tab === 'json' ? json : '';

  async function copy() {
    try {
      await navigator.clipboard.writeText(copyValue);
      void message.success(t('videoReverse.copied'));
    } catch {
      void message.error(t('videoReverse.copyFailed'));
    }
  }

  async function saveStyle() {
    if (!facts || saving) return;
    setSaving(true);
    try {
      if (await saveVideoReverseStyle(styleName, facts)) void message.success(t('videoReverse.styleSaved'));
    } catch {
      void message.error(t('canvas.imageTools.styleSaveFailed'));
    } finally {
      setSaving(false);
    }
  }

  function downloadJson() {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'video-facts.json';
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <Modal open title={t('videoReverse.results')} width={960} footer={null} onCancel={onClose}
    getContainer={surface || false}>
    <div className="video-reverse-result-body">
      {!facts ? <Space direction="vertical" className="video-reverse-result-stack">
        <Alert type="warning" showIcon message={t('videoReverse.invalid')} />
        {block(content)}
      </Space> : <>
        {facts.limitations && <Alert type="info" showIcon message={facts.limitations} />}
        <Tabs activeKey={tab} onChange={setTab} items={[
          { key: 'video', label: t('videoReverse.videoPrompt'), children: block(facts.videoPrompt) },
          { key: 'shots', label: t('videoReverse.storyboard'), children: <>
            <Table size="small" pagination={false} scroll={{ x: 820 }}
              dataSource={facts.shots.map((shot, index) => ({ ...shot, key: index + 1, time: reverseShotTime(shot) }))}
              columns={[
                { dataIndex: 'time', title: t('videoReverse.time'), width: 100 },
                { dataIndex: 'visual', title: t('videoReverse.visual'), width: 230 },
                { dataIndex: 'framing', title: t('videoReverse.composition'), width: 125 },
                { dataIndex: 'camera', title: t('videoReverse.camera'), width: 125 },
                { title: t('videoReverse.audioTrack'), render: (_, shot) => [shot.dialogue, shot.sound].filter(Boolean).join(' · '), width: 135 },
                { dataIndex: 'uncertainty', title: t('videoReverse.uncertainty'), width: 120 },
              ]} />
            <Descriptions size="small" column={1} items={[
              { key: 'dialogue', label: t('videoReverse.dialogue'), children: facts.audio.dialogue },
              { key: 'music', label: t('videoReverse.music'), children: facts.audio.music },
              { key: 'effects', label: t('videoReverse.effects'), children: facts.audio.effects },
            ].filter(({ children }) => children)} />
          </> },
          { key: 'frame', label: t('videoReverse.frameAndVideo'), children: <>
            <h4>{t('videoReverse.openingFrame')}</h4>{block(facts.openingFramePrompt)}
            <h4>{t('videoReverse.videoPrompt')}</h4>{block(facts.videoPrompt)}
          </> },
          { key: 'style', label: t('videoReverse.styleDNA'), children: <>
            <Descriptions size="small" column={1} items={styleItems} />
            {block(facts.style.prompt)}
          </> },
          { key: 'json', label: t('videoReverse.json'), children: block(json) },
        ]} />
      </>}
    </div>
    <Space wrap className="video-reverse-result-actions">
      {copyValue && <Button onClick={() => void copy()}>{t('videoReverse.copy')}</Button>}
      {facts && tab === 'shots' && <Button type="primary" disabled={!facts.shots.length}
        onClick={() => {
          if (createStoryboardFromVideoReverse(nodeId, facts)) onClose();
        }}>{t('videoReverse.makeStoryboard')}</Button>}
      {facts && tab === 'style' && facts.style.prompt && <>
        <Input aria-label={t('videoReverse.styleName')} value={styleName} onChange={(event) => setStyleName(event.target.value)} />
        <Button type="primary" loading={saving} disabled={!styleName.trim()} onClick={() => void saveStyle()}>{t('videoReverse.saveStyle')}</Button>
      </>}
      {facts && tab === 'json' && <Button onClick={downloadJson}>{t('videoReverse.downloadJson')}</Button>}
    </Space>
  </Modal>;
}
