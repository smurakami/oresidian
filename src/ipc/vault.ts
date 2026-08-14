import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';

export const INITIAL_NOTE_PATH = 'Inbox/260808_test.md';

export type AppError = {
  code: string;
  message: string;
  recoverable: boolean;
};

export type NoteDto = {
  path: string;
  content: string;
  revision: string;
  modifiedAtMs: number;
};

export type VaultTreeEntry = {
  name: string;
  path: string;
  kind: 'folder' | 'file';
  children: VaultTreeEntry[];
};

export type SearchHit = {
  path: string;
  name: string;
  excerpt: string;
  tags: string[];
};

export type TableQueryResult = {
  headers: string[];
  rows: string[][];
  rowPaths: string[];
};

export type ImportedMedia = {
  path: string;
};

export type VaultAppearance = {
  theme: 'light' | 'dark';
};

type ResolvedMedia = {
  absolutePath: string;
  vaultPath: string;
};

export function canUseVaultIpc() {
  return isTauri();
}

export async function readNote(path: string) {
  return invoke<NoteDto>('read_note', { path });
}

export function getVaultAppearance() {
  return invoke<VaultAppearance>('get_vault_appearance');
}

export async function writeNote(path: string, content: string, expectedRevision: string) {
  return invoke<NoteDto>('write_note', { path, content, expectedRevision });
}

export async function renameNote(path: string, name: string, expectedRevision: string) {
  return invoke<NoteDto>('rename_note', { path, name, expectedRevision });
}

export async function listVaultTree() {
  return invoke<VaultTreeEntry[]>('list_vault_tree');
}

export async function searchVault(query: string, limit = 50) {
  return invoke<SearchHit[]>('search_vault', { query, limit });
}

export async function queryDataview(source: string, currentPath: string) {
  return invoke<TableQueryResult>('query_dataview', { source, currentPath });
}

export async function createNote(name: string, folder?: string) {
  return invoke<NoteDto>('create_note', { name, folder });
}

export function importMedia(paths: string[]) {
  return invoke<ImportedMedia[]>('import_media', { paths });
}

export function duplicateNote(path: string) {
  return invoke<NoteDto>('duplicate_note', { path });
}

export function moveNoteToTrash(path: string) {
  return invoke<void>('move_note_to_trash', { path });
}

export async function resolveMediaUrl(notePath: string, mediaPath: string) {
  const media = await invoke<ResolvedMedia>('resolve_media', { notePath, mediaPath });
  return {
    ...media,
    assetUrl: convertFileSrc(media.absolutePath),
  };
}

export function openExternalUrl(url: string) {
  return invoke<void>('open_external_url', { url });
}

export function openMedia(notePath: string, mediaPath: string) {
  return invoke<void>('open_media', { notePath, mediaPath });
}

export function openVaultSettings() {
  return invoke<void>('open_vault_settings');
}

export function chooseVault() {
  return invoke<boolean>('choose_vault');
}

export function errorMessage(error: unknown) {
  if (typeof error === 'object' && error && 'message' in error) {
    return String(error.message);
  }
  return String(error);
}
