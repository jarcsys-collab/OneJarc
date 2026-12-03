/**
 * OneJarc authorized tool launcher.
 * Asks the OneJarc server whether the signed-in user may open the tool
 * (POST /api/tools/launch) and opens the URL it returns:
 *   - openBehavior "new-tab":  a new browser tab (falls back to the viewer if pop-ups are blocked)
 *   - openBehavior "same-tab": this tab
 *   - otherwise ("embedded"):  the viewer below, in OneJarc's content area
 * Power BI reports come back as their secure-embed URL and open in the viewer
 * with the user's own Power BI sign-in. See PATCHES.md.
 */
import { apiFetch, apiErrorMessage } from './api-fetch.js';

const LAUNCH_PATH = '/api/tools/launch';

// Usage: launchTool(toolName, { toolId }).
// The old form launchTool(toolName, email, role[, toolId]) still works; email and role are ignored.
export async function launchTool(toolName, options = {}, _legacyRole, legacyToolId) {
  const toolId = options && typeof options === 'object' ? options.toolId : legacyToolId;
  try {
    const response = await apiFetch(LAUNCH_PATH, {
      method: 'POST',
      body: { toolName, ...(toolId ? { toolId } : {}) }
    });

    if (!response.ok) {
      throw new Error(apiErrorMessage(response.data, `Authorization request failed (${response.status}).`));
    }

    const data = response.data;
    if (!data || typeof data !== 'object') {
      throw new Error('Authorization response was not valid JSON.');
    }

    if (!data.authorized) {
      alert('Access Denied: You do not have permission to view this tool.');
      return data;
    }

    if (!data.targetUrl) {
      throw new Error('Authorization succeeded, but no target URL was returned.');
    }

    if (data.openBehavior === 'same-tab') {
      window.location.assign(data.targetUrl);
    } else if (data.openBehavior === 'new-tab') {
      openInNewTab(data.targetUrl, toolName);
    } else {
      showEmbeddedTool(data.targetUrl, toolName);
    }
    return data;
  } catch (error) {
    console.error('Authorization error:', error);
    alert('An error occurred during tool authorization.');
    throw error;
  }
}

function openInNewTab(targetUrl, toolName) {
  // Open blank first so a blocked pop-up can be detected (noopener always returns null).
  const tab = window.open('', '_blank');
  if (!tab) {
    showEmbeddedTool(targetUrl, toolName);
    return;
  }
  tab.opener = null;
  tab.location.href = targetUrl;
}

// The embedded viewer opens in OneJarc's content area: right of the sidebar and below the top bar, which both stay in place
// and usable. React owns the page, so the viewer is its own fixed layer laid exactly over that area (nothing is inserted
// into React's DOM). It follows the area when the window resizes or the sidebar collapses. Choosing anything in OneJarc's
// sidebar, or searching from the top bar, closes it. On a page without that layout it covers the window, as before.
const VIEWER_ID = 'onejarc-embedded-tool-viewer';
let closeCurrentViewer = null;

function contentArea() {
  const inset = document.querySelector('[data-slot="sidebar-inset"]');
  if (!inset) return null;
  return { inset, header: inset.querySelector(':scope > header') };
}

function placeViewer(viewer) {
  const area = contentArea();
  if (!area) {
    Object.assign(viewer.style, { top: '0', left: '0', width: '100vw', height: '100vh' });
    return;
  }
  const rect = area.inset.getBoundingClientRect();
  const top = Math.max(0, area.header ? area.header.getBoundingClientRect().bottom : rect.top);
  Object.assign(viewer.style, {
    top: `${top}px`,
    left: `${Math.max(0, rect.left)}px`,
    width: `${Math.max(0, rect.width)}px`,
    height: `${Math.max(0, window.innerHeight - top)}px`
  });
}

export function closeEmbeddedTool() {
  if (closeCurrentViewer) closeCurrentViewer();
}

function createViewerShell(toolName, externalUrl) {
  closeEmbeddedTool();
  document.getElementById(VIEWER_ID)?.remove();

  const viewer = document.createElement('section');
  viewer.id = VIEWER_ID;
  viewer.setAttribute('aria-label', toolName || 'OneJARC Tool');
  Object.assign(viewer.style, {
    position: 'fixed',
    boxSizing: 'border-box',
    zIndex: '20', // above the page content, below OneJarc's top bar (z-30), its menus and the mobile sidebar (z-50)
    display: 'flex',
    flexDirection: 'column',
    background: 'var(--background, #0b0e10)',
    borderLeft: '1px solid var(--border, rgba(255,255,255,.09))'
  });

  const bar = document.createElement('div');
  Object.assign(bar.style, {
    height: '48px',
    minHeight: '48px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    padding: '0 16px',
    background: 'var(--card, #15191d)',
    borderBottom: '1px solid var(--border, rgba(255,255,255,.09))',
    color: 'var(--foreground, #f3f8f8)',
    fontFamily: 'inherit',
    fontSize: '14px',
    fontWeight: '600',
    lineHeight: '1.2'
  });

  const title = document.createElement('span');
  title.textContent = toolName || 'OneJARC Tool';
  Object.assign(title.style, { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });

  const actions = document.createElement('div');
  Object.assign(actions.style, { display: 'flex', gap: '8px', flexShrink: '0' });

  if (externalUrl) {
    const openExternal = document.createElement('button');
    openExternal.type = 'button';
    openExternal.textContent = 'Open in new tab';
    Object.assign(openExternal.style, buttonStyle());
    openExternal.addEventListener('click', () => window.open(externalUrl, '_blank', 'noopener,noreferrer'));
    actions.appendChild(openExternal);
  }

  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  Object.assign(close.style, buttonStyle());
  close.addEventListener('click', () => closeEmbeddedTool());

  actions.appendChild(close);
  bar.append(title, actions);
  viewer.appendChild(bar);
  document.body.appendChild(viewer);

  // Keep it on OneJarc's content area.
  const place = () => placeViewer(viewer);
  place();
  const area = contentArea();
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
  if (resizeObserver && area) {
    resizeObserver.observe(area.inset);
    if (area.header) resizeObserver.observe(area.header);
  }
  window.addEventListener('resize', place);
  // The sidebar can slide without resizing the content area for a moment: follow its animation.
  const sidebarMoved = () => window.requestAnimationFrame(place);
  document.addEventListener('transitionend', sidebarMoved, true);

  // Leaving the tool: a choice in OneJarc's sidebar (not its collapse rail), or a search from the top bar.
  const onClick = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || viewer.contains(target)) return;
    if (target.closest('[data-slot="sidebar"]') && target.closest('a, button') && !target.closest('[data-sidebar="rail"]')) closeEmbeddedTool();
  };
  const onKeyDown = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.key === 'Enter' && target && target.closest('[data-slot="sidebar-inset"] > header') && target.matches('input, textarea')) closeEmbeddedTool();
  };
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);

  closeCurrentViewer = () => {
    closeCurrentViewer = null;
    resizeObserver?.disconnect();
    window.removeEventListener('resize', place);
    document.removeEventListener('transitionend', sidebarMoved, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    viewer.remove();
  };

  return viewer;
}

function showEmbeddedTool(targetUrl, toolName) {
  const viewer = createViewerShell(toolName, targetUrl);

  const iframe = document.createElement('iframe');
  iframe.src = targetUrl;
  iframe.title = toolName || 'OneJARC Tool';
  iframe.allowFullscreen = true;
  iframe.setAttribute('allow', 'fullscreen; clipboard-read; clipboard-write');
  Object.assign(iframe.style, {
    width: '100%',
    flex: '1',
    minHeight: '0',
    border: '0',
    background: '#fff'
  });

  viewer.appendChild(iframe);
}

function buttonStyle() {
  return {
    border: '1px solid var(--border, rgba(255,255,255,.18))',
    borderRadius: '8px',
    background: 'transparent',
    color: 'var(--foreground, #f3f8f8)',
    padding: '6px 12px',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: '13px',
    fontWeight: '500',
    lineHeight: '1.2'
  };
}
