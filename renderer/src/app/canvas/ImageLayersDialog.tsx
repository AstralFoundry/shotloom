import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Alert, App, Button, Checkbox, Input, Modal, Segmented, Space, Spin } from 'antd';
import { desktopApi } from '@/services/desktopApi';
import { t } from '@/i18n';
import { isolateLayer, saveImageLayers, type ImageLayer, type LayerMap } from '../adapters/canvas/imageLayerActions';
import { useWorkbenchSurfaceRoot } from '../layout/workbenchSurface';
import './ImageLayersDialog.css';

function subject(id: number): ImageLayer {
  return { id, name: `${t('layers.object')} ${id}`, selected: true };
}

export function ImageLayersDialog({ path, nodeId, onClose }: { path: string; nodeId: string; onClose: () => void }) {
  const root = useWorkbenchSurfaceRoot();
  const { message } = App.useApp();
  const preview = useRef<HTMLCanvasElement>(null);
  const lasso = useRef<Path2D | null>(null);
  const [bitmap, setBitmap] = useState<ImageBitmap>();
  const [map, setMap] = useState<LayerMap>();
  const [history, setHistory] = useState<LayerMap[]>([]);
  const [layers, setLayers] = useState<ImageLayer[]>([]);
  const [active, setActive] = useState(1);
  const [view, setView] = useState<'edit' | 'preview'>('edit');
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let closed = false;
    let image: ImageBitmap | undefined;
    async function load() {
      const bytes = await desktopApi.file.readArrayBuffer(path);
      if (closed) return;
      image = await createImageBitmap(new Blob([bytes]));
      if (closed) return image.close();
      const detected = await desktopApi.file.imageLayers(path).catch(() => null);
      if (closed) return;
      const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
      const width = detected?.width ?? Math.max(1, Math.round(image.width * scale));
      const height = detected?.height ?? Math.max(1, Math.round(image.height * scale));
      const labels = new Uint16Array(width * height);
      const ids = new Set<number>();
      if (detected) {
        const data = atob(detected.labels);
        if (data.length !== labels.length) throw new Error();
        for (let index = 0; index < data.length; index++) {
          const label = data.charCodeAt(index);
          labels[index] = label;
          if (label) ids.add(label);
        }
      }
      const subjects = ids.size ? [...ids].sort((left, right) => left - right).map(subject) : [subject(1)];
      setBitmap(image);
      setLayers([...subjects, { id: 0, name: t('layers.background'), selected: true }]);
      setActive(subjects[0]?.id ?? 1);
      setMap({ width, height, labels });
    }
    void load().catch(() => {
      if (!closed) setError(true);
    });
    return () => {
      closed = true;
      image?.close();
    };
  }, [path]);

  function paint() {
    const context = preview.current?.getContext('2d');
    if (!context || !map || !bitmap) return;
    const { width, height, labels } = map;
    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
    if (view === 'preview') isolateLayer(pixels.data, width, height, map, active);
    else if (labels.includes(active)) {
      for (let index = 0; index < labels.length; index++) {
        const alpha = index * 4 + 3;
        if (labels[index] !== active) pixels.data[alpha] = (pixels.data[alpha] ?? 0) * 0.35;
      }
    }
    context.putImageData(pixels, 0, 0);
  }
  useEffect(paint, [active, map, bitmap, view]);

  function point(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    return [
      ((event.clientX - rect.left) * canvas.width) / rect.width,
      ((event.clientY - rect.top) * canvas.height) / rect.height,
    ] as const;
  }

  function finish() {
    const outline = lasso.current;
    lasso.current = null;
    if (!map || !outline) return;
    const stencil = document.createElement('canvas');
    stencil.width = map.width;
    stencil.height = map.height;
    const context = stencil.getContext('2d')!;
    context.fill(outline);
    const mask = context.getImageData(0, 0, map.width, map.height).data;
    const labels = map.labels.slice();
    for (let index = 0; index < labels.length; index++) {
      if ((mask[index * 4 + 3] ?? 0) >= 128) labels[index] = active;
    }
    setHistory((previous) => [...previous.slice(-7), map]);
    setMap({ ...map, labels });
  }

  async function save() {
    if (saving || !bitmap || !map) return;
    setSaving(true);
    try {
      const canvas = document.createElement('canvas');
      const { width, height } = bitmap;
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error(t('layers.failed'));
      await saveImageLayers(nodeId, path, width, height, layers, (id) => {
        context.clearRect(0, 0, width, height);
        context.drawImage(bitmap, 0, 0);
        const pixels = context.getImageData(0, 0, width, height);
        if (!isolateLayer(pixels.data, width, height, map, id)) return null;
        context.putImageData(pixels, 0, 0);
        return canvas.toDataURL('image/png');
      });
      void message.success(t('layers.saved'));
      onClose();
    } catch (cause) {
      void message.error(cause instanceof Error ? cause.message : t('layers.failed'));
    } finally {
      setSaving(false);
    }
  }

  const hasSubject = map?.labels.some((id) => id !== 0);
  return (
    <Modal
      open
      title={t('layers.title')}
      width={1000}
      getContainer={root || false}
      modalRender={(dialog) => <div onClick={(event) => event.stopPropagation()}>{dialog}</div>}
      onCancel={() => {
        if (!saving) onClose();
      }}
      closable={!saving}
      footer={
        <Button
          type="primary"
          loading={saving}
          onClick={() => void save()}
          disabled={!hasSubject || !layers.some((layer) => layer.selected && map?.labels.includes(layer.id))}
        >
          {t('layers.save')}
        </Button>
      }
    >
      {error ? (
        <Alert type="error" message={t('layers.failed')} />
      ) : !map ? (
        <Space>
          <Spin />
          {t('layers.loading')}
        </Space>
      ) : (
        <div className="image-layers-editor">
          <div className="image-layers-stage">
            <Space wrap>
              <Segmented<'edit' | 'preview'>
                value={view}
                onChange={setView}
                options={[
                  { label: t('layers.edit'), value: 'edit' },
                  { label: t('layers.preview'), value: 'preview' },
                ]}
              />
              <Button
                type="text"
                disabled={saving || !history.length}
                onClick={() => {
                  setMap(history.at(-1));
                  setHistory(history.slice(0, -1));
                }}
              >
                {t('layers.undo')}
              </Button>
            </Space>
            <canvas
              ref={preview}
              width={map.width}
              height={map.height}
              data-mode={view}
              aria-label={t('layers.edit')}
              onPointerDown={(event) => {
                if (saving || view !== 'edit' || !event.isPrimary || event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                lasso.current = new Path2D();
                lasso.current.moveTo(...point(event));
              }}
              onPointerMove={(event) => {
                if (!lasso.current || !event.isPrimary) return;
                lasso.current.lineTo(...point(event));
                const context = event.currentTarget.getContext('2d')!;
                context.lineWidth = (2 * map.width) / event.currentTarget.clientWidth;
                context.strokeStyle = getComputedStyle(event.currentTarget).color;
                context.stroke(lasso.current);
              }}
              onPointerUp={(event) => {
                if (event.isPrimary) finish();
              }}
              onPointerCancel={() => {
                lasso.current = null;
                paint();
              }}
            />
            <span>{!hasSubject ? t('layers.manual') : t('layers.hint')}</span>
          </div>
          <div className="image-layers-list">
            {layers.map((layer) => (
              <div key={layer.id} className="image-layers-row" data-active={active === layer.id}>
                <Checkbox
                  checked={layer.selected}
                  disabled={saving}
                  aria-label={layer.name}
                  onChange={(event) =>
                    setLayers(
                      layers.map((item) => (item === layer ? { ...item, selected: event.target.checked } : item)),
                    )
                  }
                />
                <Input
                  variant="borderless"
                  disabled={saving}
                  value={layer.name}
                  aria-label={layer.name}
                  onFocus={() => setActive(layer.id)}
                  onChange={(event) =>
                    setLayers(layers.map((item) => (item === layer ? { ...item, name: event.target.value } : item)))
                  }
                />
              </div>
            ))}
            <Button
              disabled={saving}
              onClick={() => {
                const id = Math.max(...layers.map((layer) => layer.id)) + 1;
                setLayers([subject(id), ...layers]);
                setActive(id);
                setView('edit');
              }}
            >
              ＋ {t('layers.add')}
            </Button>
            <span>{t('layers.note')}</span>
          </div>
        </div>
      )}
    </Modal>
  );
}
