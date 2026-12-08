import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addAuthorizedOrigin,
  getManifestContentScriptFiles,
  normalizeExtensionScriptPath,
  originToHostMatchPattern,
  syncDynamicContentScripts,
} from '../../src/infrastructure/browser';
import { InMemoryStorageAdapter } from '../../src/infrastructure/storage';

interface MockChromeScripting {
  registerContentScripts: ReturnType<typeof vi.fn>;
  unregisterContentScripts: ReturnType<typeof vi.fn>;
  executeScript: ReturnType<typeof vi.fn>;
}

interface MockChromeGlobal {
  runtime: {
    getURL: ReturnType<typeof vi.fn>;
    getManifest: ReturnType<typeof vi.fn>;
  };
  scripting: MockChromeScripting;
  tabs: {
    query: ReturnType<typeof vi.fn>;
  };
}

const originalChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome');

function installMockChrome(mock: MockChromeGlobal): void {
  Object.defineProperty(globalThis, 'chrome', {
    value: mock,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  if (originalChromeDescriptor) {
    Object.defineProperty(globalThis, 'chrome', originalChromeDescriptor);
  } else {
    delete (globalThis as { chrome?: unknown }).chrome;
  }
  vi.restoreAllMocks();
});

describe('Firefox/Cross-Browser Runtime Helpers', () => {
  it('normalizes Firefox moz-extension:// and relative manifest script paths safely', () => {
    installMockChrome({
      runtime: {
        getURL: vi.fn((p: string) => `moz-extension://1111-2222/${p.replace(/^\/+/, '')}`),
        getManifest: vi.fn(() => ({
          content_scripts: [
            {
              js: ['moz-extension://1111-2222/assets/content.ts-loader-abc.js'],
            },
          ],
        })),
      },
      scripting: {
        registerContentScripts: vi.fn(),
        unregisterContentScripts: vi.fn(),
        executeScript: vi.fn(),
      },
      tabs: {
        query: vi.fn(),
      },
    });

    expect(
      normalizeExtensionScriptPath('moz-extension://1111-2222/assets/content.ts-loader-abc.js')
    ).toBe('assets/content.ts-loader-abc.js');
    expect(normalizeExtensionScriptPath('/assets/content.ts-loader-abc.js')).toBe(
      'assets/content.ts-loader-abc.js'
    );
    expect(normalizeExtensionScriptPath('assets/content.ts-loader-abc.js')).toBe(
      'assets/content.ts-loader-abc.js'
    );
    expect(getManifestContentScriptFiles()).toEqual(['assets/content.ts-loader-abc.js']);

    // Reject foreign extension origins, web URLs, and path traversal
    expect(
      normalizeExtensionScriptPath('moz-extension://other-ext/assets/content.ts-loader-abc.js')
    ).toBeNull();
    expect(normalizeExtensionScriptPath('https://evil.example/script.js')).toBeNull();
    expect(normalizeExtensionScriptPath('../escape.js')).toBeNull();
  });

  it('converts origins with ports into port-free WebExtension host match patterns', () => {
    expect(originToHostMatchPattern('http://10.0.0.5:8080')).toBe('http://10.0.0.5/*');
    expect(originToHostMatchPattern('https://cvat.internal:8443/tasks/1/jobs/2')).toBe(
      'https://cvat.internal/*'
    );
    expect(originToHostMatchPattern('https://cvat.company.com')).toBe('https://cvat.company.com/*');
    expect(originToHostMatchPattern('http://[::1]:8080')).toBe('http://[::1]/*');

    expect(() => originToHostMatchPattern('ftp://cvat.internal')).toThrow();
    expect(() => originToHostMatchPattern('https://user:pass@cvat.internal')).toThrow();
  });

  it('registers relative content scripts with port-free matches and filters open tabs by exact origin', async () => {
    const registerContentScripts = vi.fn().mockResolvedValue(undefined);
    const unregisterContentScripts = vi.fn().mockResolvedValue(undefined);
    const executeScript = vi
      .fn()
      // First call for tab 10: probe whether bridge is already injected
      .mockResolvedValueOnce([{ result: false }])
      // Second call for tab 10: actual script injection
      .mockResolvedValueOnce([{ result: undefined }])
      // First call for tab 12: already injected
      .mockResolvedValueOnce([{ result: true }]);

    const query = vi.fn().mockResolvedValue([
      { id: 10, url: 'http://10.0.0.5:8080/tasks/1/jobs/2' },
      { id: 11, url: 'http://10.0.0.5:9000/other-service' },
      { id: 12, url: 'http://10.0.0.5:8080/tasks/3/jobs/4' },
    ]);

    installMockChrome({
      runtime: {
        getURL: vi.fn((p: string) => `moz-extension://ff-uuid/${p.replace(/^\/+/, '')}`),
        getManifest: vi.fn(() => ({
          content_scripts: [
            {
              js: ['moz-extension://ff-uuid/assets/content.ts-loader-ff.js'],
            },
          ],
        })),
      },
      scripting: {
        registerContentScripts,
        unregisterContentScripts,
        executeScript,
      },
      tabs: { query },
    });

    const storage = new InMemoryStorageAdapter();
    await addAuthorizedOrigin('http://10.0.0.5:8080', storage);

    expect(registerContentScripts).toHaveBeenCalledWith([
      {
        id: 'cvat-enhancer-dynamic-origins',
        js: ['assets/content.ts-loader-ff.js'],
        matches: ['http://10.0.0.5/*'],
        runAt: 'document_start',
        persistAcrossSessions: true,
      },
    ]);

    expect(query).toHaveBeenCalledWith({ url: ['http://10.0.0.5/*'] });

    // Tab 10 (exact origin match, not yet injected) gets injected with relative path.
    // Tab 11 (different port on same host) is skipped completely.
    // Tab 12 (already injected) is probed but not re-injected.
    const fileInjectCalls = executeScript.mock.calls.filter((call) =>
      Array.isArray((call[0] as { files?: unknown }).files)
    );
    expect(fileInjectCalls).toEqual([
      [
        {
          target: { tabId: 10 },
          files: ['assets/content.ts-loader-ff.js'],
        },
      ],
    ]);
  });

  it('deduplicates host match patterns across multiple ports on the same host', async () => {
    const registerContentScripts = vi.fn().mockResolvedValue(undefined);
    const unregisterContentScripts = vi.fn().mockResolvedValue(undefined);
    const executeScript = vi.fn().mockResolvedValue([{ result: true }]);
    const query = vi.fn().mockResolvedValue([]);

    installMockChrome({
      runtime: {
        getURL: vi.fn((p: string) => `moz-extension://ff-uuid/${p.replace(/^\/+/, '')}`),
        getManifest: vi.fn(() => ({
          content_scripts: [{ js: ['moz-extension://ff-uuid/assets/content.ts-loader-ff.js'] }],
        })),
      },
      scripting: { registerContentScripts, unregisterContentScripts, executeScript },
      tabs: { query },
    });

    const storage = new InMemoryStorageAdapter();
    await addAuthorizedOrigin('http://10.0.0.5:8080', storage);
    registerContentScripts.mockClear();
    await addAuthorizedOrigin('http://10.0.0.5:8081', storage);

    expect(registerContentScripts).toHaveBeenCalledWith([
      expect.objectContaining({
        matches: ['http://10.0.0.5/*'],
        js: ['assets/content.ts-loader-ff.js'],
      }),
    ]);
  });

  it('injects into already-open default CVAT tabs when host permissions are newly granted', async () => {
    const registerContentScripts = vi.fn().mockResolvedValue(undefined);
    const unregisterContentScripts = vi.fn().mockResolvedValue(undefined);
    const executeScript = vi
      .fn()
      .mockResolvedValueOnce([{ result: false }])
      .mockResolvedValueOnce([{ result: undefined }]);
    const query = vi
      .fn()
      .mockResolvedValue([{ id: 42, url: 'https://app.cvat.ai/tasks/1/jobs/2' }]);

    installMockChrome({
      runtime: {
        getURL: vi.fn((p: string) => `moz-extension://ff-uuid/${p.replace(/^\/+/, '')}`),
        getManifest: vi.fn(() => ({
          content_scripts: [{ js: ['moz-extension://ff-uuid/assets/content.ts-loader-ff.js'] }],
        })),
      },
      scripting: { registerContentScripts, unregisterContentScripts, executeScript },
      tabs: { query },
    });

    const storage = new InMemoryStorageAdapter();
    await syncDynamicContentScripts(storage, {
      extraOpenTabMatches: ['https://*.cvat.ai/*'],
    });

    // No custom origins to register dynamically, but open default CVAT tab still gets injected!
    expect(registerContentScripts).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledWith({ url: ['https://*.cvat.ai/*'] });
    expect(executeScript).toHaveBeenCalledWith({
      target: { tabId: 42 },
      files: ['assets/content.ts-loader-ff.js'],
    });
  });

  it('serializes concurrent syncDynamicContentScripts calls so unregister/register never race', async () => {
    const events: string[] = [];
    const unregisterContentScripts = vi.fn(async () => {
      events.push('unregister-start');
      await new Promise((resolve) => setTimeout(resolve, 15));
      events.push('unregister-end');
    });
    const registerContentScripts = vi.fn(async () => {
      events.push('register-start');
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push('register-end');
    });

    installMockChrome({
      runtime: {
        getURL: vi.fn((p: string) => `moz-extension://ff-uuid/${p.replace(/^\/+/, '')}`),
        getManifest: vi.fn(() => ({
          content_scripts: [{ js: ['moz-extension://ff-uuid/assets/content.ts-loader-ff.js'] }],
        })),
      },
      scripting: {
        registerContentScripts,
        unregisterContentScripts,
        executeScript: vi.fn().mockResolvedValue([{ result: true }]),
      },
      tabs: { query: vi.fn().mockResolvedValue([]) },
    });

    const storage = new InMemoryStorageAdapter();
    await storage.set('cvat-enhancer:authorized-origins', ['https://cvat.internal:8443']);

    await Promise.all([syncDynamicContentScripts(storage), syncDynamicContentScripts(storage)]);

    expect(events).toEqual([
      'unregister-start',
      'unregister-end',
      'register-start',
      'register-end',
      'unregister-start',
      'unregister-end',
      'register-start',
      'register-end',
    ]);
  });
});
