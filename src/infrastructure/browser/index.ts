import { rootLogger } from '../../core/logger';
import { DEFAULT_AUTHORIZED_ORIGINS, STORAGE_KEYS } from '../../shared/constants';
import { validateCvatOrigin } from '../../shared/utils';
import { ChromeLocalStorageAdapter, type KeyValueStorageAdapter } from '../storage';

const log = rootLogger.child('browser-runtime');

const EXTENSION_SCHEME_REGEX = /^(?:moz|chrome)-extension:\/\//i;
const ANY_SCHEME_REGEX = /^[a-zA-Z][a-zA-Z\d+\-.]*:/;

let syncDynamicScriptsQueue: Promise<void> = Promise.resolve();

export interface SyncDynamicContentScriptsOptions {
  readonly extraOpenTabMatches?: readonly string[];
}

export function getExtensionRuntimeUrl(assetPath: string): string | null {
  if (assetPath.includes('..') || /^https?:/i.test(assetPath)) {
    throw new Error(`Unsafe extension asset path rejected: "${assetPath}"`);
  }
  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    return chrome.runtime.getURL(assetPath);
  }
  return null;
}

/**
 * Normalizes a manifest content script path into a safe extension-relative path.
 * Firefox's `runtime.getManifest().content_scripts[].js` resolves entries into full
 * `moz-extension://<uuid>/...` URLs, which `scripting.registerContentScripts` rejects.
 */
export function normalizeExtensionScriptPath(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return null;
  }

  let relative: string;
  if (EXTENSION_SCHEME_REGEX.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
      try {
        const expected = new URL(chrome.runtime.getURL(''));
        if (
          parsed.protocol.toLowerCase() !== expected.protocol.toLowerCase() ||
          parsed.host.toLowerCase() !== expected.host.toLowerCase()
        ) {
          return null;
        }
      } catch {
        return null;
      }
    }
    relative = parsed.pathname.replace(/^\/+/, '');
  } else {
    if (ANY_SCHEME_REGEX.test(trimmed)) {
      return null;
    }
    relative = trimmed.replace(/^\/+/, '');
  }

  if (!relative || relative.includes('..') || relative.includes('\\')) {
    return null;
  }
  return relative;
}

/**
 * Returns deduplicated, extension-relative content script paths from the manifest.
 */
export function getManifestContentScriptFiles(): string[] {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getManifest) {
    return [];
  }
  const manifest = chrome.runtime.getManifest();
  const rawFiles = manifest.content_scripts?.[0]?.js ?? [];
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const file of rawFiles) {
    if (typeof file !== 'string') continue;
    const relative = normalizeExtensionScriptPath(file);
    if (relative && !seen.has(relative)) {
      seen.add(relative);
      normalized.push(relative);
    }
  }
  return normalized;
}

/**
 * Converts an HTTP/HTTPS URL or origin (with or without port) into a WebExtension host
 * match pattern without port numbers. Firefox MatchPattern rejects or fails to match
 * patterns that include a port (e.g. `http://10.0.0.5:8080/*`).
 */
export function originToHostMatchPattern(rawOrigin: string): string {
  const parsed = new URL(rawOrigin.trim());
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS origins can be authorized.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Embedded credentials in URLs are forbidden.');
  }
  return `${parsed.protocol}//${parsed.hostname}/*`;
}

export async function configureTrustedSessionStorageAccess(): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.session?.setAccessLevel) {
    try {
      await chrome.storage.session.setAccessLevel({
        accessLevel: 'TRUSTED_CONTEXTS',
      });
      log.info('Configured chrome.storage.session accessLevel to TRUSTED_CONTEXTS');
    } catch (err) {
      log.warn('Failed to set chrome.storage.session accessLevel', err);
    }
  }
}

export async function loadAuthorizedOrigins(
  storage: KeyValueStorageAdapter = new ChromeLocalStorageAdapter()
): Promise<readonly string[]> {
  try {
    const custom = await storage.get<unknown>(STORAGE_KEYS.AUTHORIZED_ORIGINS);
    if (Array.isArray(custom)) {
      const validCustom = custom.filter((item): item is string => typeof item === 'string');
      return Array.from(new Set([...DEFAULT_AUTHORIZED_ORIGINS, ...validCustom]));
    }
  } catch (err) {
    log.warn('Failed to read custom authorized origins from storage', err);
  }
  return [...DEFAULT_AUTHORIZED_ORIGINS];
}

export async function addAuthorizedOrigin(
  newOrigin: string,
  storage: KeyValueStorageAdapter = new ChromeLocalStorageAdapter()
): Promise<readonly string[]> {
  const parsed = new URL(newOrigin.trim());
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS origins can be authorized.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Embedded credentials in URLs are forbidden.');
  }
  const normalized = parsed.origin;
  const current = await loadAuthorizedOrigins(storage);
  const updated = Array.from(new Set([...current, normalized]));
  const customOnly = updated.filter((o) => !DEFAULT_AUTHORIZED_ORIGINS.includes(o));
  await storage.set(STORAGE_KEYS.AUTHORIZED_ORIGINS, customOnly);
  await syncDynamicContentScripts(storage);
  return updated;
}

export async function removeAuthorizedOrigin(
  originToRemove: string,
  storage: KeyValueStorageAdapter = new ChromeLocalStorageAdapter()
): Promise<readonly string[]> {
  const custom = await storage.get<unknown>(STORAGE_KEYS.AUTHORIZED_ORIGINS);
  const customOrigins = Array.isArray(custom)
    ? custom.filter((item): item is string => typeof item === 'string')
    : [];
  const nextCustom = customOrigins.filter((o) => o !== originToRemove);
  await storage.set(STORAGE_KEYS.AUTHORIZED_ORIGINS, nextCustom);
  await syncDynamicContentScripts(storage);
  return Array.from(new Set([...DEFAULT_AUTHORIZED_ORIGINS, ...nextCustom]));
}

/**
 * Injects content script files into a specific tab only if the Meow bridge is not already present.
 */
export async function injectIntoTabIfNeeded(
  tabId: number,
  files: readonly string[] = getManifestContentScriptFiles()
): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript || files.length === 0) {
    return false;
  }
  const [already] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () =>
      document.querySelector(
        'script[data-cvat-enhancer-bridge-token], script[src$="/assets/page-bridge.js"], #meow-ui-style'
      ) !== null,
  });
  if (already?.result === true) {
    return false;
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: [...files] });
  return true;
}

/**
 * Registers persistent Manifest V3 dynamic content scripts for all user-authorized custom origins
 * so that refreshing (F5) or opening new tabs on that domain automatically runs the extension.
 * Calls are serialized so concurrent triggers (storage.onChanged, permissions.onAdded, popup)
 * never race on unregister/register with the same script ID.
 */
export function syncDynamicContentScripts(
  storage: KeyValueStorageAdapter = new ChromeLocalStorageAdapter(),
  options: SyncDynamicContentScriptsOptions = {}
): Promise<void> {
  const run = syncDynamicScriptsQueue.then(
    () => runSyncDynamicContentScripts(storage, options),
    () => runSyncDynamicContentScripts(storage, options)
  );
  syncDynamicScriptsQueue = run.catch(() => undefined);
  return run;
}

async function runSyncDynamicContentScripts(
  storage: KeyValueStorageAdapter,
  options: SyncDynamicContentScriptsOptions
): Promise<void> {
  if (
    typeof chrome === 'undefined' ||
    !chrome.scripting?.registerContentScripts ||
    !chrome.runtime?.getManifest
  ) {
    return;
  }

  try {
    const contentScriptFiles = getManifestContentScriptFiles();
    if (contentScriptFiles.length === 0) {
      return;
    }

    const custom = await storage.get<unknown>(STORAGE_KEYS.AUTHORIZED_ORIGINS);
    const customOrigins = Array.isArray(custom)
      ? custom.filter((item): item is string => typeof item === 'string')
      : [];
    const authorizedOrigins = Array.from(
      new Set([...DEFAULT_AUTHORIZED_ORIGINS, ...customOrigins])
    );

    const scriptId = 'cvat-enhancer-dynamic-origins';
    try {
      await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
    } catch {
      // Ignore if not previously registered
    }

    const customMatchSet = new Set<string>();
    for (const origin of customOrigins) {
      try {
        customMatchSet.add(originToHostMatchPattern(origin));
      } catch (err) {
        log.warn(`Skipping invalid authorized origin "${origin}"`, err);
      }
    }
    const matches = Array.from(customMatchSet);

    if (matches.length > 0) {
      const script = {
        id: scriptId,
        js: contentScriptFiles,
        matches,
        runAt: 'document_start' as const,
      };
      try {
        await chrome.scripting.registerContentScripts([{ ...script, persistAcrossSessions: true }]);
      } catch (firstErr) {
        // Some browsers (e.g. older Firefox) reject optional properties; retry with the minimum.
        log.warn('registerContentScripts with persistAcrossSessions failed, retrying', firstErr);
        await chrome.scripting.registerContentScripts([script]);
      }
      log.info(
        `Registered persistent dynamic content scripts for ${matches.length} custom host pattern(s)`
      );
    }

    const extraMatches = (options.extraOpenTabMatches ?? []).filter(
      (item): item is string => typeof item === 'string' && item.trim().length > 0
    );
    const openTabMatches = Array.from(new Set([...matches, ...extraMatches]));
    if (openTabMatches.length > 0) {
      await injectIntoOpenTabs(openTabMatches, contentScriptFiles, authorizedOrigins);
    }
  } catch (err) {
    log.warn('Could not register dynamic content scripts (host permission may be required)', err);
  }
}

function isTabAuthorizedForInjection(
  tabUrl: string,
  authorizedOrigins: readonly string[]
): boolean {
  return (
    validateCvatOrigin(tabUrl, authorizedOrigins).valid ||
    validateCvatOrigin(tabUrl, DEFAULT_AUTHORIZED_ORIGINS).valid
  );
}

/**
 * Injects the content script into already-open tabs of authorized origins, so a freshly granted
 * domain works without a manual reload (the permission prompt may close the popup before it can
 * ask the background to do this).
 */
async function injectIntoOpenTabs(
  matches: readonly string[],
  files: readonly string[],
  authorizedOrigins: readonly string[]
): Promise<void> {
  if (!chrome.tabs?.query || !chrome.scripting?.executeScript) {
    return;
  }
  try {
    const tabs = await chrome.tabs.query({ url: [...matches] });
    for (const tab of tabs) {
      if (typeof tab.id !== 'number') continue;
      if (tab.url && !isTabAuthorizedForInjection(tab.url, authorizedOrigins)) {
        continue;
      }
      try {
        await injectIntoTabIfNeeded(tab.id, files);
      } catch (err) {
        log.warn('Could not inject into open tab', err);
      }
    }
  } catch (err) {
    log.warn('Could not query open tabs for injection', err);
  }
}
