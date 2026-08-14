import { useEffect, useState } from 'react';
import { errorMessage, openMedia, resolveMediaUrl } from '../../ipc/vault';

type PreviewKind = 'image' | 'video' | 'audio' | 'pdf' | undefined;

function previewKind(path: string): PreviewKind {
  const extension = path.split('.').at(-1)?.toLowerCase();
  if (['avif', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp'].includes(extension ?? '')) return 'image';
  if (['m4v', 'mov', 'mp4', 'webm'].includes(extension ?? '')) return 'video';
  if (['aac', 'flac', 'm4a', 'mp3', 'ogg', 'wav'].includes(extension ?? '')) return 'audio';
  if (extension === 'pdf') return 'pdf';
  return undefined;
}

export function FilePreview({ path }: { path: string }) {
  const kind = previewKind(path);
  const resolverPath = path.includes('/') ? path : `./${path}`;
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!kind) return;
    let cancelled = false;
    setUrl(undefined);
    setError(undefined);
    // The resolver requires a Vault-relative source path. A root-level file
    // gets an explicit relative prefix so duplicate names remain unambiguous.
    void resolveMediaUrl(path, resolverPath)
      .then(({ assetUrl }) => { if (!cancelled) setUrl(assetUrl); })
      .catch((reason: unknown) => { if (!cancelled) setError(errorMessage(reason)); });
    return () => { cancelled = true; };
  }, [kind, path, resolverPath]);

  const openExternally = () => {
    setError(undefined);
    void openMedia(path, resolverPath).catch((reason: unknown) => setError(errorMessage(reason)));
  };

  return <section className="file-preview" aria-label={`${path} のプレビュー`}>
    <p className="file-preview-path">{path}</p>
    {kind && !url && !error && <p>プレビューを読み込み中…</p>}
    {kind === 'image' && url && <img src={url} alt={path.split('/').at(-1) ?? path} />}
    {kind === 'video' && url && <video src={url} controls>この動画形式はプレビューできません。</video>}
    {kind === 'audio' && url && <audio src={url} controls>この音声形式はプレビューできません。</audio>}
    {kind === 'pdf' && url && <iframe src={url} title={path} />}
    {!kind && <p>この形式はアプリ内でプレビューできません。</p>}
    <button type="button" className="file-preview-open" onClick={openExternally}>OS規定のアプリで開く</button>
    {error && <p className="file-preview-error" role="alert">{error}</p>}
  </section>;
}
