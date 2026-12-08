/**
 * Backend REST API client for TeX Annotator.
 */

async function request(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    throw new Error((data && data.error) || `HTTP ${res.status}`);
  }
  return data;
}

export const api = {
  getConfig() {
    return request('/api/config');
  },
  getClipboard() {
    return request('/api/clipboard');
  },
  setWorkspace(root) {
    return request('/api/workspace', {
      method: 'POST',
      body: JSON.stringify({ root }),
    });
  },
  getTree() {
    return request('/api/tree');
  },
  getFile(path) {
    return request(`/api/file?path=${encodeURIComponent(path)}`);
  },
  watchFile(path) {
    return request(`/api/file/watch?path=${encodeURIComponent(path)}`);
  },
  saveFile(path, content) {
    return request('/api/file', {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    });
  },
  getAnnotations(path, scope = 'file') {
    return request(
      `/api/annotations?path=${encodeURIComponent(path)}&scope=${encodeURIComponent(scope)}`
    );
  },
  createAnnotation(payload) {
    return request('/api/annotations', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateAnnotation(id, patch) {
    return request(`/api/annotations/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },
  deleteAnnotation(id, file) {
    return request(
      `/api/annotations/${encodeURIComponent(id)}?file=${encodeURIComponent(file)}`,
      { method: 'DELETE' }
    );
  },
  addReply(id, file, body) {
    return request(`/api/annotations/${encodeURIComponent(id)}/replies`, {
      method: 'POST',
      body: JSON.stringify({ file, body }),
    });
  },
  rebindAnnotation(id, file, anchor, anchorType = 'selection') {
    return request(`/api/annotations/${encodeURIComponent(id)}/rebind`, {
      method: 'POST',
      body: JSON.stringify({ file, anchor, anchorType }),
    });
  },
  applySuggestion(id, file) {
    return request(`/api/annotations/${encodeURIComponent(id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({ file }),
    });
  },
  getSnapshots(path) {
    return request(`/api/snapshots?path=${encodeURIComponent(path)}`);
  },
  getSnapshotContent(path, id, withDiff = true) {
    return request(
      `/api/snapshots/content?path=${encodeURIComponent(path)}&id=${encodeURIComponent(id)}&diff=${withDiff ? '1' : '0'}`
    );
  },
  createSnapshot(path, note = '') {
    return request('/api/snapshots', {
      method: 'POST',
      body: JSON.stringify({ path, note }),
    });
  },
  toggleSnapshotPin(path, id, pinned) {
    return request('/api/snapshots/pin', {
      method: 'POST',
      body: JSON.stringify({ path, id, pinned }),
    });
  },
  deleteSnapshot(path, id) {
    return request(
      `/api/snapshots?path=${encodeURIComponent(path)}&id=${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
  },
  restoreState(payload) {
    return request('/api/file/restore-state', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  exportAnnotations(payload) {
    return request('/api/export', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updatePrefs(patch) {
    return request('/api/prefs', {
      method: 'POST',
      body: JSON.stringify(patch),
    });
  },
  compileTex(payload) {
    return request('/api/compile', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  openPdfExternal(path) {
    return request('/api/open-pdf-external', {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  },
  listAux(path, scope = 'stem') {
    return request(
      `/api/aux?path=${encodeURIComponent(path)}&scope=${encodeURIComponent(scope)}`
    );
  },
  cleanAux(path, scope = 'stem') {
    return request('/api/aux/clean', {
      method: 'POST',
      body: JSON.stringify({ path, scope }),
    });
  },
  shutdown() {
    return request('/api/shutdown', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
};
