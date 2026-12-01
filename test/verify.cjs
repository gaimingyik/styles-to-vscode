"use strict";

// 仅在 Node 中验证路径解析和浏览器 API 调用，不启动项目或浏览器。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const extension = path.resolve(__dirname, "..");
const scripts = ["config.js", "path-mapping.js", "devtools.js"];
let checks = 0;
function equal(actual, expected, label) { assert.deepEqual(actual, expected, label); checks++; }

function style(sourceUrl, map, viteId) {
  const comments = [];
  if (sourceUrl) comments.push(`/*# sourceURL=${sourceUrl} */`);
  if (map) comments.push(`/*# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString("base64")} */`);
  return { textContent: comments.join("\n"), getAttribute: name => name === "data-vite-dev-id" ? viteId || null : null };
}

function webpackModule(request) {
  return `/***/ ${JSON.stringify(request)}:\n/***/ function () {}\n`;
}

function environment() {
  const state = {
    styles: [], resources: [], resourceContents: {}, contentFailures: [], contentDeferred: false,
    deferred: false, resourceFailure: false, pageFailure: false, launchError: null, launchThrows: false
  };
  const calls = { resources: 0, page: 0, content: [], updates: [], sources: [], warnings: [] };
  const listeners = {};
  const pending = { contents: [] };
  const timers = new Map();
  let timerId = 0;
  const page = vm.createContext({
    TextDecoder, Uint8Array,
    atob: value => Buffer.from(value, "base64").toString("latin1"),
    document: { querySelectorAll: () => state.styles }
  });
  const context = vm.createContext({
    URL,
    setTimeout: callback => { const id = ++timerId; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
    console: { warn: (...args) => calls.warnings.push(args) },
    chrome: {
      runtime: {},
      devtools: {
        panels: {
          setOpenResourceHandler: handler => { listeners.open = handler; },
          openResource: (url, line, column) => calls.sources.push({ url, line, column })
        },
        inspectedWindow: {
          tabId: 27,
          onResourceAdded: { addListener: callback => { listeners.added = callback; } },
          onResourceContentCommitted: { addListener: callback => { listeners.committed = callback; } },
          getResources: callback => {
            calls.resources++;
            if (state.resourceFailure) throw new Error("Resources unavailable");
            if (state.deferred) pending.resources = callback;
            else callback(state.resources.map(url => ({
              url,
              getContent: done => {
                calls.content.push(url);
                if (state.contentFailures.includes(url)) throw new Error("Script unavailable");
                if (state.contentDeferred) pending.contents.push(done);
                else {
                  const content = state.resourceContents[url];
                  if (typeof content === "object" && content !== null) done(content.content, content.encoding);
                  else done(content || "", "");
                }
              }
            })));
          },
          eval: (expression, callback) => {
            calls.page++;
            if (state.pageFailure) return callback(undefined, { isError: true });
            if (state.deferred) pending.page = callback;
            else callback(vm.runInContext(expression, page), null);
          }
        },
        network: {
          onNavigated: { addListener: callback => { listeners.navigated = callback; } },
          onRequestFinished: { addListener: callback => { listeners.requestFinished = callback; } }
        }
      },
      tabs: { update: (id, options, callback) => {
        if (state.launchThrows) throw new Error("Editor API unavailable");
        calls.updates.push({ id, url: options.url });
        if (state.launchError) context.chrome.runtime.lastError = { message: state.launchError };
        callback();
        delete context.chrome.runtime.lastError;
      } }
    }
  });
  for (const file of scripts) vm.runInContext(fs.readFileSync(path.join(extension, file), "utf8"), context, { filename: file });
  return { state, calls, listeners, pending, timers, context, mapper: context.StylesToVSCode, config: context.STYLES_TO_VSCODE_CONFIG };
}

async function main() {
  const base = environment();
  const { mapper, config } = base;
  const rootA = "D:/work/project-a";
  const rootB = "E:/code/项目 B";
  const fileA = `${rootA}/src/views/index.vue`;
  const fileB = `${rootB}/src/views/index.vue`;
  const resolves = (url, expected, options = config) => equal(mapper.resolveFile(url, options), expected, String(url));

  for (const file of [fileA, fileB, "C:/sites/project/styles/home.scss", "F:/other/app/components/Panel.vue"]) {
    for (const url of [file, file.replaceAll("/", "\\"), `file:///${file}`, `file://localhost/${file}`, `http://localhost/${file}`, `http://localhost:5173/@fs/${file}`, `webpack://any-project/./${file}`]) resolves(url, file);
  }
  for (const host of ["127.0.0.1", "[::1]", "app.localhost", "192.168.1.12", "10.0.0.5", "172.16.2.3"]) resolves(`http://${host}/${fileA}`, fileA);
  for (const count of [2, 3, 4]) {
    resolves(`http://localhost/${(rootA + "/src/views/").repeat(count)}index.vue`, fileA);
    resolves(`file:///${rootA}/${"src/views/".repeat(count)}index.vue`, fileA);
    resolves(`webpack://other/${rootA}/${"src/views/".repeat(count)}${rootA}/${"src/views/".repeat(count)}index.vue`, fileA);
  }
  const legacyProject = "D:/work/legacy-project";
  const otherProject = "E:/work/another-project";
  const customerDirectory = "src/views/customers/";
  const screenshot = `http://localhost/${legacyProject}/${customerDirectory.repeat(2)}${legacyProject}/${customerDirectory.repeat(2)}customers.vue`;
  resolves(screenshot, `${legacyProject}/${customerDirectory}customers.vue`);
  equal(mapper.createVSCodeUrl(screenshot, 2262, 1), `vscode://file/${legacyProject}/${customerDirectory}customers.vue:2262:1`, "Mixed repeated path line");
  resolves(`${otherProject}/src/components/ThemePicker/src/components/ThemePicker/index.vue`, `${otherProject}/src/components/ThemePicker/index.vue`);
  resolves(`${otherProject}/src/components/RightPanel/${otherProject}/src/components/RightPanel/index.vue`, `${otherProject}/src/components/RightPanel/index.vue`);
  resolves(`${otherProject}/src/components/Toolbar/index.vue`, `${otherProject}/src/components/Toolbar/index.vue`);

  const a = { ...config, sourceUrls: [fileA, `${rootA}/src/main.js`] };
  const both = { ...config, sourceUrls: [fileA, fileB] };
  for (const url of ["src/views/index.vue", "/src/views/index.vue", "webpack://arbitrary/./src/views/index.vue", "http://localhost/src/views/index.vue", "src/views/src/views/index.vue"]) resolves(url, fileA, a);
  resolves("views/index.vue", fileA, a);
  resolves("src/new/New.vue", `${rootA}/src/new/New.vue`, a);
  resolves("src/views/index.vue", null);
  resolves("src/views/index.vue", null, both);
  resolves("src/new/New.vue", null, both);
  resolves("index.vue", null, a);
  resolves("index.vue", null, both);
  resolves("src/views/index.vue", fileA, { ...config, sourceUrls: [fileA, `${rootB}/src/Header.vue`] });
  resolves("src/new/New.vue", null, { ...config, sourceUrls: ["D:/work/src/project/src/App.vue"] });
  resolves("src/views/index.vue", fileA, { ...config, sourceUrls: [fileA, "C:/vendor/node_modules/lib/src/Theme.vue"] });
  resolves("src/views/index.vue", null, { ...config, sourceUrls: [`https://example.com/${fileA}`] });

  const cssRelative = "src/assets/styles/message.css";
  const cssFile = `${rootA}/${cssRelative}`;
  const loaderRequest = "./node_modules/css-loader/dist/cjs.js?!./node_modules/postcss-loader/src/index.js?!./" + cssRelative;
  const cssModule = webpackModule(loaderRequest) + webpackModule("./" + cssRelative);
  const moduleOptions = { ...a, webpackSourceUrls: mapper.collectWebpackSourceUrls(cssModule, config) };
  equal(Array.from(moduleOptions.webpackSourceUrls), [cssRelative], "Loader prefixes are removed before excluding dependencies");
  resolves("http://localhost/message.css", cssFile, moduleOptions);
  resolves("message.css", cssFile, moduleOptions);
  resolves("message.css", null, a);
  resolves("message.css", null, { ...config, webpackSourceUrls: [cssRelative] });
  resolves("message.css", null, { ...moduleOptions, sourceUrls: [fileA, fileB] });
  resolves("message.css", null, { ...moduleOptions, webpackSourceUrls: [cssRelative, "src/other/message.css"] });
  resolves("message.css", null, { ...moduleOptions, webpackSourceUrls: [cssRelative, "styles/message.css"] });
  resolves("message.css", cssFile, { ...config, webpackSourceUrls: [cssFile] });
  resolves("message.css", null, { ...config, webpackSourceUrls: [cssFile, `${rootB}/${cssRelative}`] });
  equal(Array.from(mapper.collectWebpackSourceUrls(webpackModule("./node_modules/lib/message.css"), config)), [], "Dependency styles remain excluded");
  equal(Array.from(mapper.collectWebpackSourceUrls('const note = "./src/assets/styles/message.css";', config)), [], "Ordinary script strings are not module evidence");
  equal(Array.from(mapper.collectWebpackSourceUrls('/***/ "./src/bad%Q0.css":\n' + cssModule, config)), [cssRelative], "Malformed source URL does not prevent reading valid modules");
  equal(Array.from(mapper.collectWebpackSourceUrls('/***/ "./src/\\x6dessage.css":\n' + cssModule, config)), [cssRelative], "Unsupported string escapes are ignored without execution");
  const unicodeModule = webpackModule("./src/样式/My File.css?version=2");
  equal(Array.from(mapper.collectWebpackSourceUrls(unicodeModule, config)), ["src/%E6%A0%B7%E5%BC%8F/My%20File.css"], "Module filenames retain Unicode and spaces");
  resolves("http://localhost/My%20File.css", `${rootA}/src/样式/My File.css`, {
    ...a, webpackSourceUrls: mapper.collectWebpackSourceUrls(unicodeModule, config)
  });
  const reservedModule = webpackModule("./src/assets/styles/My%20File%23one%25.css");
  resolves("http://localhost/My%20File%23one%25.css", `${rootA}/src/assets/styles/My File#one%.css`, {
    ...a, webpackSourceUrls: mapper.collectWebpackSourceUrls(reservedModule, config)
  });
  equal(Array.from(mapper.collectWebpackSourceUrls(webpackModule("D:\\work\\project-a\\src\\assets\\styles\\message.css"), config)), [cssFile], "Windows module paths are normalized");
  equal(mapper.isScriptResource("http://localhost/static/js/app.js?time=1"), true, "Local scripts can supply module metadata");
  equal(mapper.isScriptResource("https://example.com/app.js"), false, "External scripts are not inspected");

  const indexed = environment();
  let sourceReads = 0;
  let moduleReads = 0;
  let urlParses = 0;
  const indexedSources = [];
  const indexedModules = [];
  Object.defineProperty(indexedSources, 0, { get: () => { sourceReads++; return fileA; } });
  Object.defineProperty(indexedModules, 0, { get: () => { moduleReads++; return cssRelative; } });
  indexed.context.URL = class extends URL {
    constructor(...args) { super(...args); urlParses++; }
  };
  const resolver = indexed.mapper.createResolver({ ...config, sourceUrls: indexedSources, webpackSourceUrls: indexedModules });
  const preparationReads = [sourceReads, moduleReads];
  equal(preparationReads.every(count => count > 0), true, "Source paths are prepared when a resolver is created");
  equal(resolver.resolveFile("http://localhost/message.css"), cssFile, "Indexed filename lookup resolves the expected path");
  const parsesAfterFirstLookup = urlParses;
  equal(resolver.createVSCodeUrl("http://localhost/message.css", 176, 1), mapper.createVSCodeUrl(cssFile, 176, 1), "Cached path produces the first requested line");
  equal(resolver.createVSCodeUrl("http://localhost/message.css", 230, 9), mapper.createVSCodeUrl(cssFile, 230, 9), "A new line and column are applied to the cached path");
  equal(resolver.createVSCodeUrl("http://localhost/message.css"), mapper.createVSCodeUrl(cssFile), "Cached path retains default line and column behavior");
  equal(urlParses, parsesAfterFirstLookup, "Repeated successful lookups reuse the decoded and encoded path");
  equal(resolver.resolveFile("http://localhost/missing.css"), null, "Unknown filenames remain unresolved");
  const parsesAfterMissingLookup = urlParses;
  equal(resolver.resolveFile("http://localhost/missing.css"), null, "Unresolved results can be reused within the same snapshot");
  equal(urlParses, parsesAfterMissingLookup, "Repeated unresolved lookups reuse their cached result");
  for (let i = 0; i < 20; i++) resolver.resolveFile(`http://localhost/message.css?lookup=${i}`);
  equal([sourceReads, moduleReads], preparationReads, "Distinct resource URLs reuse prepared source paths and filename indices");

  const changingOptions = { ...config, sourceUrls: [fileA], webpackSourceUrls: [cssRelative] };
  const oldResolver = mapper.createResolver(changingOptions);
  equal(oldResolver.resolveFile("message.css"), cssFile, "Initial snapshot resolves the first project");
  changingOptions.sourceUrls[0] = fileB;
  equal(oldResolver.resolveFile("message.css"), cssFile, "A resolver consistently uses its original source snapshot");
  equal(mapper.createResolver(changingOptions).resolveFile("message.css"), `${rootB}/${cssRelative}`, "A new snapshot uses updated project paths");
  equal(mapper.resolveFile("message.css", changingOptions), `${rootB}/${cssRelative}`, "Existing one-shot callers observe updated config arrays");
  changingOptions.webpackSourceUrls.push("src/other/message.css");
  equal(mapper.createResolver(changingOptions).resolveFile("message.css"), null, "An updated index retains same-name ambiguity");
  const filenameKeys = mapper.createResolver({ ...a, webpackSourceUrls: ["src/styles/constructor.css", "src/styles/__proto__.css"] });
  equal(filenameKeys.resolveFile("constructor.css"), `${rootA}/src/styles/constructor.css`, "Filename indices accept built-in object property names");
  equal(filenameKeys.resolveFile("__proto__.css"), `${rootA}/src/styles/__proto__.css`, "Filename indices do not collide with object prototypes");

  for (const nested of ["src/components/src/Button.vue", "src/components/components/Button.vue", "src/views/foo/src/views/other/Test.vue"]) resolves(`${rootA}/${nested}`, `${rootA}/${nested}`);
  for (const url of [null, "", "data:text/css,body{}", "blob:http://localhost/example.scss", "vscode://file/D:/a.scss", "D:/bad%Q0.scss", "D:/bad%00.scss", "D:/bad%3F.scss", "D:/source.scss:stream", "D:/../../outside.scss", "file://server/share/file.scss", "file:///home/project/src/App.vue", `http://example.com/${fileA}`, `${rootA}/src/${rootB}/src/App.vue`, `${rootA}/src/views/old/${rootA}/src/views/new/Test.vue`, `${rootA}/node_modules/lib/theme.scss`, "webpack:///./node_modules/css-loader!./src/App.vue", `${rootA}/src/main.js`, `${rootA}/src/main.ts`, `http://localhost/${rootA}/src/App.vue${rootA}/src/App.vue`]) resolves(url, null, a);
  equal(mapper.createVSCodeUrl(`${rootB}/src/样式/My%20File%23one.scss`, 12, 3), `vscode://file/E:/code/%E9%A1%B9%E7%9B%AE%20B/src/%E6%A0%B7%E5%BC%8F/My%20File%23one.scss:12:3`, "Unicode and reserved filename characters");
  equal("projectRoot" in config, false, "No fixed project root");
  equal("webpackNamespaces" in config, false, "No namespace allowlist");

  const direct = environment();
  await direct.listeners.open({ url: fileB }, 98, 4);
  equal(direct.calls.updates[0], { id: 27, url: mapper.createVSCodeUrl(fileB, 98, 4) }, "Direct absolute link launches editor");
  equal(direct.calls.page + direct.calls.resources, 0, "Absolute links do not scan page metadata");
  await direct.listeners.open({ url: `${rootA}/node_modules/lib/theme.scss` }, 51, 2);
  equal(direct.calls.sources[0], { url: `${rootA}/node_modules/lib/theme.scss`, line: 50, column: 1 }, "Dependency behavior unchanged");

  const metadata = environment();
  metadata.state.styles = [style(null, { version: 3, sourceRoot: rootB + "/src/views", sources: ["index.vue"] })];
  await metadata.listeners.open({ url: "webpack://new-name/./src/views/index.vue" }, 123, 2);
  equal(metadata.calls.updates[0], { id: 27, url: mapper.createVSCodeUrl(fileB, 123, 2) }, "Inline Source Map resolves relative path");
  await metadata.listeners.open({ url: "src/views/index.vue" }, 124, 3);
  equal(metadata.calls.page, 1, "Metadata cached within a page");
  equal(metadata.calls.resources, 1, "Resource list cached within a page");
  metadata.state.styles = [style(null, null, fileA)];
  metadata.listeners.navigated("http://localhost/another-project");
  await metadata.listeners.open({ url: "src/views/index.vue" }, 50, 1);
  equal(metadata.calls.updates[2].url, mapper.createVSCodeUrl(fileA, 50, 1), "Navigation discards previous project context");
  metadata.state.styles = [style(fileB)];
  metadata.listeners.added({ url: "new-style" });
  await metadata.listeners.open({ url: "src/views/index.vue" }, 60, 1);
  equal(metadata.calls.updates[3].url, mapper.createVSCodeUrl(fileB, 60, 1), "Added resources invalidate metadata cache");

  const ambiguous = environment();
  ambiguous.state.resources = [fileA, fileB];
  await ambiguous.listeners.open({ url: "src/views/index.vue" }, 30, 9);
  equal(ambiguous.calls.updates.length, 0, "Ambiguous project never launches editor");
  equal(ambiguous.calls.sources[0], { url: "src/views/index.vue", line: 29, column: 8 }, "Ambiguous link stays in browser with original position");
  const missing = environment();
  missing.state.pageFailure = true;
  missing.state.resourceFailure = true;
  await missing.listeners.open({ url: "src/views/index.vue" }, 20, 1);
  equal(missing.calls.sources.length, 1, "Unavailable metadata falls back");

  const timeout = environment();
  timeout.state.deferred = true;
  const timed = timeout.listeners.open({ url: "src/views/index.vue" }, 20, 1);
  for (const callback of Array.from(timeout.timers.values())) callback();
  await timed;
  equal(timeout.calls.sources.length, 1, "Unresponsive metadata falls back after timeout");
  const stale = environment();
  stale.state.deferred = true;
  const previousClick = stale.listeners.open({ url: "src/views/index.vue" }, 20, 1);
  stale.listeners.navigated("http://localhost/new-project");
  stale.pending.resources([{ url: fileA }]);
  stale.pending.page([fileA], null);
  await previousClick;
  equal(stale.calls.updates.length + stale.calls.sources.length, 0, "An old in-flight click cannot act on the new page");

  const scriptUrl = "http://localhost/static/js/app.js?time=1";
  const externalScript = "https://example.com/app.js";
  const webpack = environment();
  webpack.state.styles = [style(fileA), style(null, { version: 3, sources: ["message.css"], sourcesContent: [".el-dialog {}"] })];
  webpack.state.resources = [scriptUrl, externalScript, "http://localhost/logo.png"];
  webpack.state.resourceContents[scriptUrl] = cssModule;
  await Promise.all([
    webpack.listeners.open({ url: "http://localhost/message.css" }, 176, 1),
    webpack.listeners.open({ url: "http://localhost/message.css" }, 177, 4)
  ]);
  equal(webpack.calls.updates.map(call => call.url), [mapper.createVSCodeUrl(cssFile, 176, 1), mapper.createVSCodeUrl(cssFile, 177, 4)], "Bare CSS links preserve line and column through the normal handler");
  equal(webpack.calls.content, [scriptUrl], "Concurrent clicks share one script scan and skip remote resources");
  await webpack.listeners.open({ url: "src/views/index.vue" }, 70, 2);
  equal(webpack.calls.content, [scriptUrl], "Existing relative links keep the metadata fast path");
  const addedChunk = "http://localhost/new-chunk.js";
  webpack.state.resources.push(addedChunk);
  webpack.state.resourceContents[addedChunk] = webpackModule("./src/other/message.css");
  webpack.listeners.added({ url: addedChunk });
  await webpack.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  equal(webpack.calls.content, [scriptUrl, addedChunk], "Only newly added scripts are read after a resource change");
  equal(webpack.calls.sources.at(-1), { url: "http://localhost/message.css", line: 175, column: 0 }, "Multiple same-name modules fall back to DevTools");
  webpack.state.styles = [style(fileB)];
  webpack.state.resources = [scriptUrl];
  webpack.state.resourceContents[scriptUrl] = cssModule;
  webpack.listeners.navigated("http://localhost/project-b");
  await webpack.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  equal(webpack.calls.updates.at(-1).url, mapper.createVSCodeUrl(`${rootB}/${cssRelative}`, 176, 1), "Script lookup follows the current page project after navigation");

  const incomplete = environment();
  const chunkUrl = "http://localhost/static/js/async.js";
  incomplete.state.styles = [style(fileA)];
  incomplete.state.resources = [scriptUrl, chunkUrl];
  incomplete.state.resourceContents[scriptUrl] = cssModule;
  incomplete.state.contentFailures = [chunkUrl];
  await incomplete.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  equal(incomplete.calls.updates.length, 0, "Partial script results cannot establish a unique file");
  incomplete.state.contentFailures = [];
  await incomplete.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  equal(incomplete.calls.updates[0].url, mapper.createVSCodeUrl(cssFile, 176, 1), "Failed script reads can be retried on the next click");
  equal(incomplete.calls.content.filter(url => url === scriptUrl).length, 1, "Retrying a failed script reuses other successful script results");

  const encoded = environment();
  encoded.state.styles = [style(fileA)];
  encoded.state.resources = [scriptUrl];
  encoded.state.resourceContents[scriptUrl] = { content: Buffer.from(cssModule).toString("base64"), encoding: "base64" };
  await encoded.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  equal(encoded.calls.updates.length, 0, "Encoded script contents fall back without guessing");

  const slowScript = environment();
  slowScript.state.styles = [style(fileA)];
  slowScript.state.resources = [scriptUrl];
  slowScript.state.contentDeferred = true;
  const pendingScript = slowScript.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  await new Promise(resolve => setImmediate(resolve));
  for (const callback of Array.from(slowScript.timers.values())) callback();
  await pendingScript;
  slowScript.pending.contents[0](cssModule, "");
  equal(slowScript.calls.updates.length, 0, "A late script callback cannot launch after timeout");
  equal(slowScript.calls.sources.length, 1, "Script timeout returns to DevTools once");

  const oldScript = environment();
  oldScript.state.styles = [style(fileA)];
  oldScript.state.resources = [scriptUrl];
  oldScript.state.contentDeferred = true;
  const oldPageClick = oldScript.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  await new Promise(resolve => setImmediate(resolve));
  oldScript.listeners.navigated("http://localhost/project-b");
  oldScript.pending.contents[0](cssModule, "");
  await oldPageClick;
  equal(oldScript.calls.updates.length + oldScript.calls.sources.length, 0, "A script read from the previous page cannot open a file on the new page");

  const growingPage = environment();
  growingPage.state.styles = [style(fileA)];
  growingPage.state.resources = [scriptUrl];
  growingPage.state.contentDeferred = true;
  const activeClick = growingPage.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  await new Promise(resolve => setImmediate(resolve));
  growingPage.listeners.added({ url: "http://localhost/status.svg" });
  growingPage.pending.contents[0](cssModule, "");
  await activeClick;
  equal(growingPage.calls.updates[0].url, mapper.createVSCodeUrl(cssFile, 176, 1), "Same-page resource additions do not silently cancel an active click");
  equal(growingPage.calls.sources.length, 0, "A resolved same-page click opens the editor once");
  growingPage.state.contentDeferred = false;
  growingPage.state.resourceContents[scriptUrl] = cssModule + webpackModule("./src/other/message.css");
  growingPage.listeners.committed({ url: scriptUrl }, growingPage.state.resourceContents[scriptUrl]);
  await growingPage.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  equal(growingPage.calls.resources, 2, "New resources still invalidate the cache for subsequent clicks");
  equal(growingPage.calls.updates.length, 1, "The next click observes newly ambiguous module paths");
  equal(growingPage.calls.sources.length, 1, "An unresolved subsequent click still reaches the DevTools fallback");

  const cachedScripts = environment();
  const vendorUrl = "http://localhost/static/js/chunk-vendors.js";
  cachedScripts.state.styles = [style(fileA)];
  cachedScripts.state.resources = [vendorUrl, scriptUrl];
  cachedScripts.state.resourceContents[scriptUrl] = cssModule;
  equal(cachedScripts.calls.content.length, 0, "Scripts are read on demand");
  await cachedScripts.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  await cachedScripts.listeners.open({ url: "http://localhost/message.css" }, 177, 2);
  cachedScripts.listeners.added({ url: "http://localhost/new-image.png" });
  await cachedScripts.listeners.open({ url: "http://localhost/message.css" }, 178, 3);
  equal(cachedScripts.calls.content, [vendorUrl, scriptUrl], "An added image reuses both populated and empty script caches");
  cachedScripts.state.resourceContents[scriptUrl] = webpackModule("./src/new/message.css");
  cachedScripts.listeners.committed({ url: scriptUrl }, cachedScripts.state.resourceContents[scriptUrl]);
  await cachedScripts.listeners.open({ url: "http://localhost/message.css" }, 10, 2);
  equal(cachedScripts.calls.content, [vendorUrl, scriptUrl, scriptUrl], "A content change rereads only the changed script");
  equal(cachedScripts.calls.updates.at(-1).url, mapper.createVSCodeUrl(`${rootA}/src/new/message.css`, 10, 2), "Changed script paths replace cached paths");
  cachedScripts.state.resourceContents[scriptUrl] = cssModule;
  cachedScripts.listeners.requestFinished({ request: { url: scriptUrl } });
  await cachedScripts.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  equal(cachedScripts.calls.content, [vendorUrl, scriptUrl, scriptUrl, scriptUrl], "Reloading the same script URL refreshes its cache");
  equal(cachedScripts.calls.updates.at(-1).url, mapper.createVSCodeUrl(cssFile, 176, 1), "Reloaded script content is used for navigation");
  cachedScripts.listeners.requestFinished({ request: { url: "http://localhost/api/status" } });
  await cachedScripts.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  equal(cachedScripts.calls.content.length, 4, "Ordinary network requests keep script caches");
  cachedScripts.listeners.navigated("http://localhost/project-b");
  cachedScripts.state.styles = [style(fileB)];
  await cachedScripts.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  equal(cachedScripts.calls.content.slice(-2), [vendorUrl, scriptUrl], "Navigation clears every script cache");
  equal(cachedScripts.calls.updates.at(-1).url, mapper.createVSCodeUrl(`${rootB}/${cssRelative}`, 176, 1), "Navigation uses the new page project context");

  const sharedRead = environment();
  sharedRead.state.styles = [style(fileA)];
  sharedRead.state.resources = [scriptUrl];
  sharedRead.state.contentDeferred = true;
  const firstSharedClick = sharedRead.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  await new Promise(resolve => setImmediate(resolve));
  sharedRead.listeners.added({ url: "http://localhost/image.png" });
  const secondSharedClick = sharedRead.listeners.open({ url: "http://localhost/message.css" }, 177, 2);
  await new Promise(resolve => setImmediate(resolve));
  equal(sharedRead.calls.content, [scriptUrl], "Clicks with different metadata snapshots share an in-flight script read");
  sharedRead.pending.contents[0](cssModule, "");
  await Promise.all([firstSharedClick, secondSharedClick]);
  equal(sharedRead.calls.updates.length, 2, "Both clicks complete after the shared read");

  const changedRead = environment();
  changedRead.state.styles = [style(fileA)];
  changedRead.state.resources = [scriptUrl];
  changedRead.state.contentDeferred = true;
  const staleScriptClick = changedRead.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  await new Promise(resolve => setImmediate(resolve));
  changedRead.listeners.committed({ url: scriptUrl }, "updated script");
  const freshScriptClick = changedRead.listeners.open({ url: "http://localhost/message.css" }, 177, 2);
  await new Promise(resolve => setImmediate(resolve));
  changedRead.pending.contents[1](webpackModule("./src/new/message.css"), "");
  await freshScriptClick;
  for (const callback of Array.from(changedRead.timers.values())) callback();
  await staleScriptClick;
  equal(changedRead.calls.updates.length, 1, "An invalidated in-flight read cannot open its old path");
  equal(changedRead.calls.updates[0].url, mapper.createVSCodeUrl(`${rootA}/src/new/message.css`, 177, 2), "A concurrent fresh read opens the updated path");
  changedRead.pending.contents[0](cssModule, "");
  await changedRead.listeners.open({ url: "http://localhost/message.css" }, 178, 3);
  equal(changedRead.calls.content.length, 2, "A stale timeout or callback cannot remove the newer script cache");
  equal(changedRead.calls.updates.at(-1).url, mapper.createVSCodeUrl(`${rootA}/src/new/message.css`, 178, 3), "Subsequent clicks reuse the newer result");

  const resolverCache = environment();
  let resolverCount = 0;
  resolverCache.context.StylesToVSCode = {
    ...resolverCache.mapper,
    createResolver: options => { resolverCount++; return resolverCache.mapper.createResolver(options); }
  };
  resolverCache.state.styles = [style(fileA)];
  resolverCache.state.resources = [scriptUrl];
  resolverCache.state.resourceContents[scriptUrl] = cssModule;
  await resolverCache.listeners.open({ url: "http://localhost/message.css" }, 176, 1);
  const resolversAfterInitialClick = resolverCount;
  await resolverCache.listeners.open({ url: "http://localhost/message.css" }, 200, 8);
  equal(resolversAfterInitialClick, 2, "The handler prepares one metadata index and one Webpack index");
  equal(resolverCount, resolversAfterInitialClick, "Repeated clicks reuse the prepared resolver");
  equal(resolverCache.calls.updates.at(-1).url, mapper.createVSCodeUrl(cssFile, 200, 8), "Normal handler caching preserves the current click position");
  resolverCache.state.resourceContents[scriptUrl] = webpackModule("./src/new/message.css");
  resolverCache.listeners.committed({ url: scriptUrl }, resolverCache.state.resourceContents[scriptUrl]);
  await resolverCache.listeners.open({ url: "http://localhost/message.css" }, 210, 4);
  equal(resolverCount, resolversAfterInitialClick + 2, "A script update replaces page indices and final-path caches");
  equal(resolverCache.calls.updates.at(-1).url, mapper.createVSCodeUrl(`${rootA}/src/new/message.css`, 210, 4), "A cached old path is replaced after a script update");
  resolverCache.state.resourceContents[scriptUrl] += webpackModule("./src/other/message.css");
  resolverCache.listeners.committed({ url: scriptUrl }, resolverCache.state.resourceContents[scriptUrl]);
  await resolverCache.listeners.open({ url: "http://localhost/message.css" }, 210, 4);
  equal(resolverCache.calls.sources.length, 1, "Updated same-name ambiguity invalidates a previously successful path");
  resolverCache.state.resourceContents[scriptUrl] = cssModule;
  resolverCache.listeners.committed({ url: scriptUrl }, cssModule);
  await resolverCache.listeners.open({ url: "http://localhost/message.css" }, 220, 3);
  equal(resolverCache.calls.updates.at(-1).url, mapper.createVSCodeUrl(cssFile, 220, 3), "An unresolved cached path is reconsidered after an update");

  const failure = environment();
  failure.state.launchError = "Editor unavailable";
  await failure.listeners.open({ url: fileA }, 22, 4);
  equal(failure.calls.sources[0], { url: fileA, line: 21, column: 3 }, "Editor launch failure keeps browser fallback");
  failure.state.launchThrows = true;
  await failure.listeners.open({ url: fileA });
  equal(failure.calls.sources[1], { url: fileA, line: 0, column: 0 }, "Unavailable editor API is handled");

  let existingFiles = 0;
  for (const root of process.argv.slice(2)) {
    function walk(directory) {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === "node_modules") continue;
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(file);
        else if (entry.isFile() && /\.(vue|css|scss|sass|less|styl|stylus)$/i.test(entry.name)) {
          const normalized = file.replaceAll("\\", "/");
          resolves(normalized, normalized);
          equal(fs.existsSync(mapper.resolveFile(normalized)), true, normalized);
          existingFiles++;
        }
      }
    }
    walk(path.join(root, "src"));
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(extension, "manifest.json"), "utf8"));
  equal(manifest.version, "1.2.2", "Indexed path resolver extension version");
  equal(manifest.permissions, undefined, "No new permissions");
  equal(manifest.host_permissions, undefined, "No new host permissions");
  console.log(JSON.stringify({ checksPassed: checks, existingFilesChecked: existingFiles, multiProjectExample: mapper.resolveFile(`${otherProject}/src/components/Toolbar/index.vue`), status: "passed" }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
