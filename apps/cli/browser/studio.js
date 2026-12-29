// XVOIS Studio UI: submits a URL to the local compiler and renders the result.
// All untrusted values are rendered with textContent, never innerHTML.
(function () {
  "use strict";

  var form = document.getElementById("compile-form");
  var urlInput = document.getElementById("url");
  var authTokenInput = document.getElementById("auth-token");
  var compileButton = document.getElementById("compile-btn");
  var status = document.getElementById("status");
  var resultSection = document.getElementById("result-section");
  var resultTitle = document.getElementById("result-title");
  var resultMeta = document.getElementById("result-meta");
  var runtimeLink = document.getElementById("runtime-link");
  var statGrid = document.getElementById("stat-grid");
  var publishedList = document.getElementById("published-list");
  var heldList = document.getElementById("held-list");
  var adapterList = document.getElementById("adapter-list");
  var runtimeFrame = document.getElementById("runtime-frame");

  function makeElement(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (typeof text === "string") element.textContent = text;
    return element;
  }

  function setStatus(message, kind) {
    status.textContent = message;
    status.className = "status" + (kind ? " " + kind : "");
    status.setAttribute("role", kind === "err" ? "alert" : "status");
  }

  function validateWebsiteUrl(value) {
    if (!value) return "Enter a website URL to compile.";
    var parsed;
    try {
      parsed = new URL(value);
    } catch {
      return "Enter a complete URL, for example https://example.com.";
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "Only http:// and https:// URLs can be compiled.";
    }
    if (!parsed.hostname) return "The URL needs a hostname, for example example.com.";
    return null;
  }

  function renderCapability(capability, includeReasons) {
    var item = makeElement("article", "cap-item");
    var head = makeElement("div", "cap-item-head");
    head.appendChild(makeElement("strong", "", capability.name || capability.id));
    head.appendChild(makeElement("code", "", capability.id));
    item.appendChild(head);

    var badges = makeElement("div", "badge-row");
    badges.appendChild(makeElement("span", "badge", capability.kind || "unknown"));
    badges.appendChild(makeElement("span", "badge", "source: " + (capability.source || "unknown")));
    badges.appendChild(makeElement("span", "badge", "risk: " + (capability.riskLevel || "unknown")));
    if (Array.isArray(capability.permissions) && capability.permissions.length > 0) {
      badges.appendChild(makeElement("span", "badge", "scope: " + capability.permissions.join(", ")));
    }
    if (Array.isArray(capability.parameters) && capability.parameters.length > 0) {
      var parameterLabel = capability.kind === "api_read" ? "query: " : "input: ";
      badges.appendChild(makeElement("span", "badge badge-query", parameterLabel + capability.parameters.join(", ")));
    }
    item.appendChild(badges);

    if (capability.description) {
      item.appendChild(makeElement("p", "muted", capability.description));
    }
    if (includeReasons && Array.isArray(capability.gateReasons) && capability.gateReasons.length > 0) {
      item.appendChild(makeElement("p", "reason", "Held: " + capability.gateReasons.join(" ")));
    }
    return item;
  }

  function renderCapabilities(container, items, includeReasons) {
    while (container.firstChild) container.removeChild(container.firstChild);
    if (!Array.isArray(items) || items.length === 0) {
      container.appendChild(makeElement("p", "muted", includeReasons ? "No held-back capabilities." : "No published capabilities."));
      return;
    }
    items.forEach(function (item) {
      container.appendChild(renderCapability(item, includeReasons));
    });
  }

  function renderAdapters(adapters) {
    while (adapterList.firstChild) adapterList.removeChild(adapterList.firstChild);
    if (!Array.isArray(adapters) || adapters.length === 0) {
      adapterList.appendChild(makeElement("p", "muted", "No discovery adapters ran."));
      return;
    }
    adapters.forEach(function (adapter) {
      var item = makeElement("div", "cap-item");
      var head = makeElement("div", "cap-item-head");
      head.appendChild(makeElement("strong", "", adapter.adapter));
      head.appendChild(makeElement("span", "badge", adapter.status));
      item.appendChild(head);
      item.appendChild(makeElement("p", "muted", adapter.detail));
      adapterList.appendChild(item);
    });
  }

  function renderStats(stats) {
    while (statGrid.firstChild) statGrid.removeChild(statGrid.firstChild);
    var entries = [
      ["Pages crawled", stats.pagesCrawled],
      ["Capabilities discovered", stats.discovered],
      ["Published", stats.published],
      ["Held back", stats.heldBack],
      ["Artifacts written", stats.artifactsWritten],
      ["Artifact check", stats.artifactCheck && stats.artifactCheck.ok ? "OK" : "FAILED"],
    ];
    entries.forEach(function (entry) {
      var card = makeElement("div", "stat");
      card.appendChild(makeElement("span", "", entry[0]));
      card.appendChild(makeElement("strong", "", String(entry[1])));
      statGrid.appendChild(card);
    });
  }

  function renderResult(payload) {
    resultTitle.textContent = payload.site.title || payload.site.url;
    resultMeta.textContent = payload.site.url + " - bundle " + payload.bundleId;
    runtimeLink.href = payload.runtimeUrl;
    runtimeFrame.src = payload.runtimeUrl;
    renderStats(payload.stats);
    renderCapabilities(publishedList, payload.published, false);
    renderCapabilities(heldList, payload.heldBack, true);
    renderAdapters(payload.adapters);
    resultSection.hidden = false;
  }

  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    var url = urlInput.value.trim();
    var validation = validateWebsiteUrl(url);
    if (validation) {
      urlInput.setAttribute("aria-invalid", "true");
      setStatus(validation, "err");
      urlInput.focus();
      return;
    }
    urlInput.removeAttribute("aria-invalid");

    compileButton.disabled = true;
    resultSection.hidden = true;
    setStatus("Compiling " + url + " ... crawling and fetching discovery documents.", "");

    try {
      var headers = { "content-type": "application/json" };
      var token = authTokenInput ? authTokenInput.value.trim() : "";
      if (token) headers.authorization = "Bearer " + token;
      var response = await fetch("/api/compile", {
        method: "POST",
        headers: headers,
        body: JSON.stringify({ url: url }),
      });
      var payload;
      try {
        payload = await response.json();
      } catch {
        throw new Error("Server returned invalid JSON.");
      }
      if (!response.ok) {
        throw new Error((payload.error || "COMPILE_FAILED") + ": " + (payload.message || "Compilation failed."));
      }
      renderResult(payload);
      setStatus("Done. Bundle " + payload.bundleId + " is ready.", "ok");
    } catch (error) {
      setStatus(error && error.message ? error.message : String(error), "err");
    } finally {
      compileButton.disabled = false;
    }
  });
})();
