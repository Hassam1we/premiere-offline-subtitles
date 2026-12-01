/* Caption Studio CEP Controller — State-driven Premiere Pro Panel */
(function () {
    "use strict";

    var fs = require("fs");
    var path = require("path");
    var os = require("os");
    var childProcess = require("child_process");
    var Engine = window.CaptionEngine;

    function getExtensionRoot() {
        var raw = decodeURIComponent(window.location.pathname);
        if (/^\/[A-Za-z]:/.test(raw)) {
            raw = raw.slice(1);
        }
        return path.dirname(raw);
    }

    var EXT_ROOT = getExtensionRoot();
    var CONFIG_PATH = path.join(EXT_ROOT, "config.json");
    var PY_SCRIPT = path.join(EXT_ROOT, "python", "transcribe.py");

    var SOURCE_BUTTON_LABELS = {
        sequence: "Transcribe Sequence",
        inout: "Transcribe In / Out",
        selected: "Transcribe Selected",
        file: "Transcribe File"
    };

    var state = {
        activeTab: "transcript",
        workflowState: "initial", // initial | transcribing | transcript_ready | configure_captions | generating_captions | completed
        mode: "sequence",
        silenceMode: "sequence",
        silences: [],
        busy: false,
        activeChildProc: null,
        cancelledByUser: false,
        cachedModels: [],
        autoPickedModel: false,
        transcript: [],
        selectedSegmentId: null,
        pendingDeleteSegmentIdx: null,
        searchQuery: "",
        captions: [],
        seqFps: 25.0,
        outputBaseDir: "",
        outputBaseName: "subtitles",
        lastSrtPath: "",
        captionSettings: {
            preset: "subtitle_default",
            maxChars: 42,
            minDuration: 3.0,
            gapFrames: 0,
            syncOffsetMs: -120,
            lines: 2
        },
        isEditingWord: false,
        playheadTimer: null,
        pollingInFlight: false,
        lastActiveWordEl: null,
        ignoreWatcherUntil: 0,
        lockedAfterClick: false,
        lockedPlayheadSec: null,
        config: loadConfig(),
        env: null
    };

    function qs(id) {
        return document.getElementById(id);
    }

    function loadConfig() {
        try {
            if (fs.existsSync(CONFIG_PATH)) {
                return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
            }
        } catch (err) {
            console.warn("Failed to read config.json:", err);
        }
        return {};
    }

    function resolvePython() {
        var candidates = [
            state.config.pythonPath,
            path.join(os.homedir(), "AppData", "Local", "Programs", "Python", "Python311", "python.exe"),
            path.join(os.homedir(), "AppData", "Local", "Programs", "Python", "Python312", "python.exe"),
            path.join(os.homedir(), "AppData", "Local", "Programs", "Python", "Python310", "python.exe"),
            "python"
        ];
        for (var i = 0; i < candidates.length; i++) {
            var c = candidates[i];
            if (!c) continue;
            if (c === "python" || fs.existsSync(c)) return c;
        }
        return "python";
    }

    function evalJSX(script) {
        return new Promise(function (resolve, reject) {
            if (!window.__adobe_cep__ || typeof window.__adobe_cep__.evalScript !== "function") {
                reject(new Error("Premiere Pro CEP bridge is unavailable outside Premiere Pro."));
                return;
            }
            window.__adobe_cep__.evalScript(script, function (res) {
                if (res === "EvalScript error.") {
                    reject(new Error("ExtendScript execution failed."));
                    return;
                }
                try {
                    resolve(JSON.parse(res));
                } catch (err) {
                    resolve({ ok: true, raw: res });
                }
            });
        });
    }

    /* StatusIndicator helpers */
    function showBanner(bannerId, type, htmlOrText, countText) {
        var el = qs(bannerId);
        if (!htmlOrText) {
            el.className = "status-banner hidden";
            el.innerHTML = "";
            return;
        }
        el.className = "status-banner " + (type === "error" ? "is-error" : "is-success");
        if (type === "error") {
            el.textContent = htmlOrText;
        } else {
            el.innerHTML = "";
            var left = document.createElement("div");
            left.className = "status-banner-left";
            left.innerHTML =
                '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
                '<circle cx="8" cy="8" r="6.2"/><path d="M5.2 8.2l1.9 1.9 3.7-3.8"/></svg>';
            var msgSpan = document.createElement("span");
            msgSpan.textContent = htmlOrText;
            left.appendChild(msgSpan);
            el.appendChild(left);

            if (countText) {
                var cnt = document.createElement("span");
                cnt.className = "status-count";
                cnt.textContent = countText;
                el.appendChild(cnt);
            }
        }
    }

    function setProcessing(visible, percent, msg, allowCancel) {
        var bar = qs("processingIndicator");
        var headerPill = qs("headerProcessPill");
        if (!visible) {
            bar.classList.add("hidden");
            headerPill.classList.add("hidden");
            return;
        }
        bar.classList.remove("hidden");
        headerPill.classList.remove("hidden");
        headerPill.textContent = Math.round(percent || 0) + "%";
        qs("processingMsg").textContent = msg || "Processing...";
        qs("processingPct").textContent = Math.round(percent || 0) + "%";
        qs("processingBarFill").style.width = Math.max(0, Math.min(100, percent || 0)) + "%";
        qs("cancelTranscribeBtn").classList.toggle("hidden", !allowCancel);
    }

    function setWorkflowState(nextState) {
        state.workflowState = nextState;
        state.busy = nextState === "transcribing" || nextState === "generating_captions";

        qs("transcribeBtn").disabled = state.busy;
        qs("downloadModelBtn").disabled = state.busy;
        qs("refreshBtn").disabled = state.busy;
        qs("openCreateCaptionsBtn").disabled = state.busy || state.transcript.length === 0;
        qs("confirmCreateCaptionsBtn").disabled = state.busy;
        qs("applyCaptionsBtn").disabled = state.busy || state.captions.length === 0;
        qs("saveSrtOnlyBtn").disabled = state.busy || state.captions.length === 0;
        qs("importSrtBtn").disabled = state.busy;
        qs("detectSilencesBtn").disabled = state.busy;
        qs("askDeleteSilencesBtn").disabled = state.busy || countCheckedSilences() === 0;

        var studioPill = qs("studioStatePill");
        if (nextState === "generating_captions") {
            studioPill.textContent = "Generating...";
            studioPill.className = "status-pill is-accent";
        } else {
            studioPill.textContent = "Ready";
            studioPill.className = "status-pill is-success";
        }
    }

    /* MainNavigation & Progressive Disclosure */
    function switchTab(tabName, subMode) {
        state.activeTab = tabName;
        document.querySelectorAll(".nav-tab").forEach(function (b) {
            var active = b.getAttribute("data-tab") === tabName;
            b.classList.toggle("is-active", active);
            b.setAttribute("aria-selected", active ? "true" : "false");
        });

        qs("transcriptWorkspace").classList.toggle("hidden", tabName !== "transcript");
        qs("captionsWorkspace").classList.toggle("hidden", tabName !== "captions");
        qs("silencesWorkspace").classList.toggle("hidden", tabName !== "silences");

        if (tabName === "captions") {
            var showConfig = subMode === "configure" || (state.captions.length === 0 && state.transcript.length > 0 && subMode !== "list");
            qs("captionConfigView").classList.toggle("hidden", !showConfig);
            qs("captionsListView").classList.toggle("hidden", showConfig);
            if (showConfig) {
                setWorkflowState("configure_captions");
                syncCaptionControlsFromState();
                updateLivePreview();
            }
        } else if (tabName === "silences" && !state.busy) {
            refreshStatus();
        }
    }

    function updateTranscribeButtonLabel() {
        qs("transcribeBtn").textContent = SOURCE_BUTTON_LABELS[state.mode] || "Transcribe Sequence";
    }

    function updateModelCacheBadge() {
        var model = qs("modelSelect").value;
        var isCached = state.cachedModels.indexOf(model) !== -1;
        var badge = qs("modelCacheBadge");
        var dot = qs("inlineCacheDot");
        if (isCached) {
            badge.textContent = "Cached Offline";
            badge.className = "status-pill is-success";
            dot.textContent = "Offline OK";
            dot.style.color = "var(--success)";
        } else {
            badge.textContent = "Not Cached";
            badge.className = "status-pill is-warn";
            dot.textContent = "Online needed";
            dot.style.color = "#E7B75A";
        }
    }

    function isEnglishOnlyModel(modelName) {
        return /\.en$/.test(modelName) || modelName === "distil-large-v3.5";
    }

    function ensureMultilingualModelIfNeeded() {
        var accent = qs("accentSelect").value;
        var vocabInput = qs("vocabInput");
        if (accent === "roman-ur" || accent === "ur") {
            vocabInput.placeholder = "e.g. speaker names, Roman Urdu words, brands...";
        } else {
            vocabInput.placeholder = "e.g. Slough, Barclays, lorry, NHS, speaker names...";
        }

        if (accent === "roman-ur" || accent === "ur" || accent === "auto") {
            var modelEl = qs("modelSelect");
            if (isEnglishOnlyModel(modelEl.value)) {
                var multiPref = ["large-v3-turbo", "large-v3", "medium", "small", "tiny"];
                var picked = "small";
                for (var i = 0; i < multiPref.length; i++) {
                    if (state.cachedModels.indexOf(multiPref[i]) !== -1) {
                        picked = multiPref[i];
                        break;
                    }
                }
                modelEl.value = picked;
                updateModelCacheBadge();
            }
        }
    }

    /* TranscriptEditor & TranscriptSegment */
    function setActiveWordElement(matched) {
        var list = qs("transcriptList");
        if (state.lastActiveWordEl && state.lastActiveWordEl !== matched) {
            state.lastActiveWordEl.classList.remove("is-active-word");
        }
        if (matched) {
            matched.classList.add("is-active-word");
            if (list && qs("followPlayheadCheckbox") && qs("followPlayheadCheckbox").checked) {
                var listRect = list.getBoundingClientRect();
                var tokRect = matched.getBoundingClientRect();
                if (tokRect.top < listRect.top || tokRect.bottom > listRect.bottom) {
                    matched.scrollIntoView({ block: "nearest", behavior: "smooth" });
                }
            }
        }
        state.lastActiveWordEl = matched;
    }

    function highlightWordAtTime(seconds) {
        var list = qs("transcriptList");
        if (!list) return;
        var tokens = list.querySelectorAll(".word-token");
        var matched = null;

        // Pass 1: exact half-open interval [start, end) prevents matching the previous word.
        for (var i = 0; i < tokens.length; i++) {
            var s = Number(tokens[i].getAttribute("data-start"));
            var e = Number(tokens[i].getAttribute("data-end"));
            if (seconds >= s && seconds < e) {
                matched = tokens[i];
                break;
            }
        }

        // Pass 2: small gap fallback only when playhead sits between words.
        if (!matched) {
            for (var j = 0; j < tokens.length; j++) {
                var s2 = Number(tokens[j].getAttribute("data-start"));
                var e2 = Number(tokens[j].getAttribute("data-end"));
                if (seconds >= s2 - 0.03 && seconds <= e2 + 0.03) {
                    matched = tokens[j];
                    break;
                }
            }
        }

        setActiveWordElement(matched);
    }

    function stopPlayheadWatcher() {
        if (state.playheadTimer) {
            clearInterval(state.playheadTimer);
            state.playheadTimer = null;
        }
        state.pollingInFlight = false;
    }

    function startPlayheadWatcher() {
        stopPlayheadWatcher();
        if (!qs("followPlayheadCheckbox") || !qs("followPlayheadCheckbox").checked) return;
        if (!state.transcript || state.transcript.length === 0) return;

        state.playheadTimer = setInterval(function () {
            if (
                state.busy ||
                state.isEditingWord ||
                state.activeTab !== "transcript" ||
                !state.transcript ||
                state.transcript.length === 0 ||
                !qs("followPlayheadCheckbox").checked ||
                state.pollingInFlight ||
                Date.now() < state.ignoreWatcherUntil
            ) {
                return;
            }
            if (!window.__adobe_cep__) return;
            state.pollingInFlight = true;
            evalJSX("OfflineSubtitles.getPlayerPositionSeconds()")
                .then(function (res) {
                    if (res && res.ok && typeof res.seconds === "number") {
                        if (state.lockedAfterClick) {
                            if (state.lockedPlayheadSec === null) {
                                state.lockedPlayheadSec = res.seconds;
                                return;
                            }
                            if (Math.abs(res.seconds - state.lockedPlayheadSec) < 0.03) {
                                return;
                            }
                            state.lockedAfterClick = false;
                            state.lockedPlayheadSec = null;
                        }
                        highlightWordAtTime(res.seconds);
                    }
                })
                .catch(function () {})
                .finally(function () {
                    state.pollingInFlight = false;
                });
        }, 250);
    }

    function syncBlockTextFromWords(block) {
        block.text = Engine.joinCleanWords((block.words || []).map(function (w) { return w.word; }));
        block.dirty = false;
    }

    function selectSegment(segmentId) {
        state.selectedSegmentId = segmentId;
        var rows = qs("transcriptList").querySelectorAll(".segment-row");
        rows.forEach(function (r) {
            var isSel = Number(r.getAttribute("data-seg-id")) === Number(segmentId);
            r.classList.toggle("is-selected", isSel);
            var tag = r.querySelector(".selected-tag");
            if (tag) tag.classList.toggle("hidden", !isSel);
        });
    }

    function renderTranscriptEditor() {
        var section = qs("transcriptEditorSection");
        var list = qs("transcriptList");
        list.innerHTML = "";
        state.lastActiveWordEl = null;

        if (!state.transcript || state.transcript.length === 0) {
            section.classList.add("hidden");
            qs("openCreateCaptionsBtn").disabled = true;
            stopPlayheadWatcher();
            return;
        }

        section.classList.remove("hidden");
        qs("openCreateCaptionsBtn").disabled = state.busy;
        qs("transcriptCountLabel").textContent =
            state.transcript.length + (state.transcript.length === 1 ? " segment" : " segments");

        var searchLower = (state.searchQuery || "").trim().toLowerCase();

        state.transcript.forEach(function (block, idx) {
            if (!Array.isArray(block.words) || block.words.length === 0) {
                block.words = Engine.mapTextToWords(block.text, block.start, block.end);
            }
            if (!block.id) block.id = idx + 1;

            var isSelected = state.selectedSegmentId === block.id;
            var row = document.createElement("div");
            row.className = "segment-row" + (isSelected ? " is-selected" : "");
            row.setAttribute("data-seg-id", String(block.id));
            row.setAttribute("role", "listitem");
            row.tabIndex = 0;

            row.addEventListener("click", function () {
                selectSegment(block.id);
            });
            row.addEventListener("keydown", function (e) {
                if (e.target === row && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    selectSegment(block.id);
                    evalJSX("OfflineSubtitles.seekToSeconds(" + Number(block.start) + ")").catch(function () {});
                }
            });

            var top = document.createElement("div");
            top.className = "segment-top";

            var timeBtn = document.createElement("button");
            timeBtn.type = "button";
            timeBtn.className = "time-jump";
            timeBtn.title = "Jump Premiere playhead to segment start";
            timeBtn.textContent =
                Engine.formatSmpte(block.start, state.seqFps) + " \u2013 " + Engine.formatSmpte(block.end, state.seqFps);
            timeBtn.addEventListener("click", function (ev) {
                ev.stopPropagation();
                selectSegment(block.id);
                evalJSX("OfflineSubtitles.seekToSeconds(" + Number(block.start) + ")")
                    .then(function () { highlightWordAtTime(Number(block.start) + 0.01); })
                    .catch(function (err) { showBanner("transcriptStatusBanner", "error", err.message); });
            });

            var actions = document.createElement("div");
            actions.className = "segment-actions";

            var selTag = document.createElement("span");
            selTag.className = "selected-tag" + (isSelected ? "" : " hidden");
            selTag.textContent = "Selected";
            actions.appendChild(selTag);

            var editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "row-btn";
            editBtn.textContent = block.editingBlock ? "Done" : "Edit";
            editBtn.title = block.editingBlock ? "Save full segment" : "Edit full segment text";
            editBtn.addEventListener("click", function (ev) {
                ev.stopPropagation();
                if (block.editingBlock) {
                    var taEl = row.querySelector("textarea.segment-textarea");
                    if (taEl) {
                        block.text = taEl.value;
                        block.words = Engine.mapTextToWords(block.text, block.start, block.end);
                        block.dirty = false;
                    }
                    block.editingBlock = false;
                } else {
                    block.editingBlock = true;
                }
                renderTranscriptEditor();
            });
            actions.appendChild(editBtn);

            if (state.pendingDeleteSegmentIdx === idx) {
                var confirmDelBtn = document.createElement("button");
                confirmDelBtn.type = "button";
                confirmDelBtn.className = "row-btn is-danger";
                confirmDelBtn.textContent = "Confirm?";
                confirmDelBtn.addEventListener("click", function (ev) {
                    ev.stopPropagation();
                    state.pendingDeleteSegmentIdx = null;
                    state.transcript.splice(idx, 1);
                    renderTranscriptEditor();
                });

                var cancelDelBtn = document.createElement("button");
                cancelDelBtn.type = "button";
                cancelDelBtn.className = "row-btn";
                cancelDelBtn.textContent = "No";
                cancelDelBtn.addEventListener("click", function (ev) {
                    ev.stopPropagation();
                    state.pendingDeleteSegmentIdx = null;
                    renderTranscriptEditor();
                });

                actions.appendChild(confirmDelBtn);
                actions.appendChild(cancelDelBtn);
            } else {
                var delBtn = document.createElement("button");
                delBtn.type = "button";
                delBtn.className = "row-btn is-danger";
                delBtn.title = "Delete segment";
                delBtn.textContent = "\u00d7";
                delBtn.addEventListener("click", function (ev) {
                    ev.stopPropagation();
                    state.pendingDeleteSegmentIdx = idx;
                    renderTranscriptEditor();
                });
                actions.appendChild(delBtn);
            }

            top.appendChild(timeBtn);
            top.appendChild(actions);
            row.appendChild(top);

            if (block.editingBlock) {
                var ta = document.createElement("textarea");
                ta.className = "segment-textarea";
                ta.rows = Math.min(4, Math.max(2, Math.ceil((block.text || "").length / 44)));
                ta.value = block.text || "";
                ta.addEventListener("click", function (ev) { ev.stopPropagation(); });
                ta.addEventListener("input", function () {
                    block.text = ta.value;
                    block.dirty = true;
                });
                row.appendChild(ta);
            } else {
                var flow = document.createElement("div");
                flow.className = "word-flow";

                block.words.forEach(function (wObj, wIdx) {
                    var span = document.createElement("span");
                    var isMatch = searchLower && wObj.word.toLowerCase().indexOf(searchLower) !== -1;
                    span.className = "word-token" + (isMatch ? " is-match" : "");
                    span.textContent = wObj.word;
                    span.setAttribute("data-start", String(wObj.start));
                    span.setAttribute("data-end", String(wObj.end));
                    span.title = Engine.formatSmpte(wObj.start, state.seqFps) + " (click: jump, 2x click: edit)";

                    span.addEventListener("click", function (ev) {
                        ev.stopPropagation();
                        selectSegment(block.id);
                        if (state.isEditingWord) return;
                        state.ignoreWatcherUntil = Date.now() + 450;
                        state.lockedAfterClick = true;
                        state.lockedPlayheadSec = null;
                        setActiveWordElement(span);
                        evalJSX("OfflineSubtitles.seekToSeconds(" + (Number(wObj.start) + 0.002) + ")").catch(function (err) {
                            showBanner("transcriptStatusBanner", "error", err.message);
                        });
                    });

                    span.addEventListener("dblclick", function (ev) {
                        ev.stopPropagation();
                        if (state.isEditingWord) return;
                        state.isEditingWord = true;

                        var input = document.createElement("input");
                        input.type = "text";
                        input.className = "word-edit-input";
                        input.value = wObj.word;
                        input.size = Math.max(4, wObj.word.length + 1);

                        var finished = false;
                        function commitEdit(save) {
                            if (finished) return;
                            finished = true;
                            state.isEditingWord = false;
                            if (save) {
                                var nextVal = input.value.trim();
                                if (!nextVal) {
                                    block.words.splice(wIdx, 1);
                                } else {
                                    var splitParts = nextVal.split(/\s+/).filter(Boolean);
                                    if (splitParts.length === 1) {
                                        wObj.word = splitParts[0];
                                    } else {
                                        var replacements = Engine.mapTextToWords(nextVal, wObj.start, wObj.end);
                                        Array.prototype.splice.apply(block.words, [wIdx, 1].concat(replacements));
                                    }
                                }
                                syncBlockTextFromWords(block);
                            }
                            renderTranscriptEditor();
                        }

                        input.addEventListener("keydown", function (ke) {
                            if (ke.key === "Enter") {
                                ke.preventDefault();
                                commitEdit(true);
                            } else if (ke.key === "Escape") {
                                ke.preventDefault();
                                commitEdit(false);
                            }
                        });
                        input.addEventListener("blur", function () {
                            commitEdit(true);
                        });

                        span.replaceWith(input);
                        input.focus();
                        input.select();
                    });

                    flow.appendChild(span);
                });

                row.appendChild(flow);
            }

            list.appendChild(row);
        });

        startPlayheadWatcher();
    }

    /* CaptionWorkspace: Presets, Sliders & Live Preview */
    function syncCaptionControlsFromState() {
        var s = state.captionSettings;
        qs("maxCharsRange").value = String(s.maxChars);
        qs("maxCharsVal").textContent = String(s.maxChars);

        qs("minDurRange").value = String(s.minDuration);
        qs("minDurVal").textContent = s.minDuration + "s";

        qs("gapFramesRange").value = String(s.gapFrames);
        qs("gapFramesVal").textContent = s.gapFrames + (Number(s.gapFrames) === 1 ? " frame" : " frames");

        qs("syncOffsetRange").value = String(s.syncOffsetMs);
        qs("syncOffsetVal").textContent = s.syncOffsetMs + " ms";

        document.querySelectorAll(".layout-segmented .seg-option").forEach(function (btn) {
            btn.classList.toggle("is-active", Number(btn.getAttribute("data-lines")) === Number(s.lines));
        });

        var matched = Engine.matchPresetKey(s);
        s.preset = matched;
        qs("presetSelect").value = matched;
        qs("previewLayoutBadge").textContent = Number(s.lines) === 1 ? "Single" : "Double";
    }

    function updateLivePreview() {
        var sampleBlocks = [];
        if (state.transcript && state.transcript.length > 0) {
            var chosen = null;
            if (state.selectedSegmentId !== null) {
                for (var i = 0; i < state.transcript.length; i++) {
                    if (state.transcript[i].id === state.selectedSegmentId) {
                        chosen = state.transcript[i];
                        break;
                    }
                }
            }
            sampleBlocks = [chosen || state.transcript[0]];
        } else {
            sampleBlocks = [{
                start: 0,
                end: 3.5,
                text: "I used to think that editing subtitles took forever until now.",
                dirty: true
            }];
        }

        var previewCues = Engine.buildCaptionsFromTranscript(sampleBlocks, state.captionSettings, state.seqFps);
        var previewText = previewCues.length > 0 ? previewCues[0].text : "Sample caption preview";
        qs("previewCaptionText").textContent = previewText;
    }

    function applyPreset(presetKey) {
        var p = Engine.PRESETS[presetKey];
        if (!p) return;
        state.captionSettings.preset = presetKey;
        state.captionSettings.maxChars = p.maxChars;
        state.captionSettings.minDuration = p.minDuration;
        state.captionSettings.gapFrames = p.gapFrames;
        state.captionSettings.syncOffsetMs = p.syncOffsetMs;
        state.captionSettings.lines = p.lines;
        syncCaptionControlsFromState();
        updateLivePreview();
    }

    function renderCaptionsListView() {
        var list = qs("captionList");
        var empty = qs("captionsEmptyState");
        var footer = qs("captionFooterActions");
        var badge = qs("captionCountBadge");

        list.innerHTML = "";
        badge.textContent = String(state.captions.length);
        badge.className = "status-pill" + (state.captions.length > 0 ? " is-success" : "");

        if (!state.captions || state.captions.length === 0) {
            empty.classList.remove("hidden");
            list.classList.add("hidden");
            footer.classList.add("hidden");
            return;
        }

        empty.classList.add("hidden");
        list.classList.remove("hidden");
        footer.classList.remove("hidden");

        state.captions.forEach(function (cue, idx) {
            var row = document.createElement("div");
            row.className = "segment-row";
            row.setAttribute("role", "listitem");

            var top = document.createElement("div");
            top.className = "segment-top";

            var timeBtn = document.createElement("button");
            timeBtn.type = "button";
            timeBtn.className = "time-jump";
            timeBtn.title = "Jump Premiere playhead here";
            timeBtn.textContent =
                (idx + 1) + ".  " +
                Engine.formatSmpte(cue.start, state.seqFps) + " \u2013 " + Engine.formatSmpte(cue.end, state.seqFps);
            timeBtn.addEventListener("click", function () {
                evalJSX("OfflineSubtitles.seekToSeconds(" + Number(cue.start) + ")").catch(function (err) {
                    showBanner("captionsStatusBanner", "error", err.message);
                });
            });

            var actions = document.createElement("div");
            actions.className = "segment-actions";

            if (idx < state.captions.length - 1) {
                var mergeBtn = document.createElement("button");
                mergeBtn.type = "button";
                mergeBtn.className = "row-btn";
                mergeBtn.title = "Merge with next caption";
                mergeBtn.textContent = "Merge \u2193";
                mergeBtn.addEventListener("click", function () {
                    var next = state.captions[idx + 1];
                    cue.end = Math.max(cue.end, next.end);
                    cue.text = (String(cue.text || "").trim() + "\n" + String(next.text || "").trim()).trim();
                    state.captions.splice(idx + 1, 1);
                    renderCaptionsListView();
                });
                actions.appendChild(mergeBtn);
            }

            var delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "row-btn is-danger";
            delBtn.title = "Remove caption";
            delBtn.textContent = "\u00d7";
            delBtn.addEventListener("click", function () {
                state.captions.splice(idx, 1);
                renderCaptionsListView();
            });
            actions.appendChild(delBtn);

            top.appendChild(timeBtn);
            top.appendChild(actions);

            var ta = document.createElement("textarea");
            ta.className = "segment-textarea";
            ta.rows = Math.min(3, Math.max(2, String(cue.text || "").split(/\r?\n/).length));
            ta.value = cue.text || "";
            ta.addEventListener("input", function () {
                state.captions[idx].text = ta.value;
            });

            row.appendChild(top);
            row.appendChild(ta);
            list.appendChild(row);
        });
    }

    /* Python Process Runner with Cancellation */
    function runPython(args, onEvent, cancellable) {
        return new Promise(function (resolve, reject) {
            var pythonExe = resolvePython();
            var fullArgs = ["-u", PY_SCRIPT].concat(args);
            if (state.config.ffmpegPath && fs.existsSync(state.config.ffmpegPath)) {
                fullArgs.push("--ffmpeg", state.config.ffmpegPath);
            }

            var proc = childProcess.spawn(pythonExe, fullArgs, { windowsHide: true });
            if (cancellable) {
                state.activeChildProc = proc;
                state.cancelledByUser = false;
            }

            var stdoutBuf = "";
            var stderrBuf = "";
            var finalEvent = null;

            proc.stdout.on("data", function (chunk) {
                stdoutBuf += chunk.toString();
                var lines = stdoutBuf.split(/\r?\n/);
                stdoutBuf = lines.pop();
                lines.forEach(function (line) {
                    var trimmed = line.trim();
                    if (!trimmed) return;
                    try {
                        var ev = JSON.parse(trimmed);
                        if (ev.type === "done" || ev.type === "status" || ev.type === "downloaded" || ev.type === "silences" || ev.type === "error") {
                            finalEvent = ev;
                        }
                        if (onEvent) onEvent(ev);
                    } catch (e) {
                        console.log("Python:", trimmed);
                    }
                });
            });

            proc.stderr.on("data", function (chunk) {
                stderrBuf += chunk.toString();
            });

            proc.on("error", function (err) {
                if (cancellable) state.activeChildProc = null;
                reject(new Error("Could not launch Python (" + pythonExe + "): " + err.message));
            });

            proc.on("close", function (code) {
                if (cancellable) state.activeChildProc = null;
                if (state.cancelledByUser) {
                    reject(new Error("CANCELLED_BY_USER"));
                    return;
                }
                if (stdoutBuf.trim()) {
                    try {
                        var tail = JSON.parse(stdoutBuf.trim());
                        if (tail.type === "done" || tail.type === "status" || tail.type === "downloaded" || tail.type === "silences" || tail.type === "error") {
                            finalEvent = tail;
                        }
                        if (onEvent) onEvent(tail);
                    } catch (ignore) {}
                }
                if (code === 0 && finalEvent && finalEvent.type !== "error") {
                    resolve(finalEvent);
                } else {
                    var msg = (finalEvent && finalEvent.message) || stderrBuf.trim() || ("Process exited with code " + code);
                    reject(new Error(msg));
                }
            });
        });
    }

    async function refreshStatus() {
        try {
            var pyStatus = await runPython(["--check"], null, false);
            state.cachedModels = pyStatus.cached_models || [];
            if (!state.autoPickedModel && state.cachedModels.length > 0) {
                var selectEl = qs("modelSelect");
                if (state.cachedModels.indexOf(selectEl.value) === -1) {
                    var preference = [
                        "large-v3-turbo", "large-v3", "medium.en", "medium",
                        "distil-medium.en", "small.en", "distil-large-v3.5",
                        "small", "base.en", "tiny.en", "tiny"
                    ];
                    for (var p = 0; p < preference.length; p++) {
                        if (state.cachedModels.indexOf(preference[p]) !== -1) {
                            selectEl.value = preference[p];
                            break;
                        }
                    }
                }
                state.autoPickedModel = true;
            }
            updateModelCacheBadge();

            var gpuPill = qs("gpuStatusPill");
            var gpuText = qs("gpuStatusText");
            if (pyStatus.faster_whisper_installed && pyStatus.ffmpeg_path) {
                gpuText.textContent = pyStatus.cuda_available ? "GPU Ready" : "CPU Ready";
                gpuPill.className = "status-pill is-success";
            } else {
                gpuText.textContent = "Missing Deps";
                gpuPill.className = "status-pill is-danger";
                showBanner(
                    "transcriptStatusBanner",
                    "error",
                    "Missing dependency: faster-whisper=" + pyStatus.faster_whisper_installed + ", ffmpeg=" + (pyStatus.ffmpeg_path || "missing")
                );
            }
        } catch (err) {
            qs("gpuStatusText").textContent = "Engine Error";
            qs("gpuStatusPill").className = "status-pill is-danger";
            showBanner("transcriptStatusBanner", "error", err.message);
        }

        try {
            var env = await evalJSX("OfflineSubtitles.getEnvironmentInfo()");
            state.env = env;
            if (env && env.ok) {
                state.seqFps = Number(env.fps) || 25.0;
                var fpsClean = state.seqFps.toFixed(2).replace(/\.00$/, "");
                qs("footerSeqName").textContent = env.hasSequence ? env.sequenceName + " \u2022 " + fpsClean + " fps" : "No active sequence";

                var sel = Number(env.selectedCount) || 0;
                var selBadge = qs("selectionBadge");
                selBadge.textContent = sel + " selected";
                selBadge.className = "status-pill" + (sel > 0 ? " is-success" : "");

                var ioBadge = qs("inOutBadge");
                var silenceIoPill = qs("silenceIoPill");
                if (env.hasInOut) {
                    var ioText = Engine.formatSmpte(env.inSeconds, state.seqFps) + " \u2013 " + Engine.formatSmpte(env.outSeconds, state.seqFps);
                    ioBadge.textContent = ioText;
                    ioBadge.className = "status-pill is-success";
                    if (silenceIoPill) {
                        silenceIoPill.textContent = "I/O " + ioText;
                        silenceIoPill.className = "status-pill is-success";
                    }
                } else {
                    ioBadge.textContent = "No I/O";
                    ioBadge.className = "status-pill";
                    if (silenceIoPill) {
                        silenceIoPill.textContent = "No I/O";
                        silenceIoPill.className = "status-pill";
                    }
                }
            } else {
                qs("footerSeqName").textContent = "Sequence unavailable";
            }
        } catch (err) {
            qs("footerSeqName").textContent = "Premiere Pro offline";
        }
    }

    function buildSrtOutputPath(baseDir, baseName) {
        var safeDir = baseDir && fs.existsSync(baseDir) ? path.join(baseDir, "Subtitles") : path.join(os.tmpdir(), "PremiereOfflineSubtitles");
        fs.mkdirSync(safeDir, { recursive: true });
        var cleanName = (baseName || "subtitles").replace(/[<>:"/\\|?*]+/g, "_").trim() || "subtitles";
        var stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        return path.join(safeDir, cleanName + "_" + stamp + ".srt");
    }

    async function handleTranscribe() {
        if (state.busy) return;
        showBanner("transcriptStatusBanner", "", "");
        setWorkflowState("transcribing");
        setProcessing(true, 2, "Preparing audio...", true);

        var tempTimelineJson = "";
        try {
            var inputArg = "";
            var outputBaseDir = "";
            var outputBaseName = "subtitles";

            if (state.mode === "sequence" || state.mode === "selected" || state.mode === "inout") {
                var prepMsg = "Reading sequence clips...";
                if (state.mode === "selected") prepMsg = "Reading selected timeline clips...";
                if (state.mode === "inout") prepMsg = "Reading In/Out range clips...";
                setProcessing(true, 4, prepMsg, true);

                var seqData = await evalJSX("OfflineSubtitles.getSequenceAudioData(" + JSON.stringify(state.mode) + ")");
                if (!seqData || !seqData.ok) {
                    throw new Error((seqData && seqData.error) || "Could not read active sequence.");
                }
                if (!seqData.clips || seqData.clips.length === 0) {
                    var emptyMsg = "No unmuted audio clips with source files found. Try File mode for nested sequences.";
                    if (state.mode === "selected") emptyMsg = "No selected audio clips found on unmuted tracks.";
                    if (state.mode === "inout") emptyMsg = "No unmuted audio clips overlap your In/Out range.";
                    throw new Error(emptyMsg);
                }

                state.seqFps = Number(seqData.fps) || state.seqFps;
                tempTimelineJson = path.join(os.tmpdir(), "ppro_timeline_" + Date.now() + ".json");
                fs.writeFileSync(tempTimelineJson, JSON.stringify(seqData), "utf8");
                inputArg = tempTimelineJson;
                outputBaseDir = seqData.projectDir;
                outputBaseName = seqData.sequenceName;
            } else {
                var mediaPath = qs("mediaFilePath").value.trim();
                if (!mediaPath || !fs.existsSync(mediaPath)) {
                    throw new Error("Please choose a valid video or audio file first.");
                }
                inputArg = mediaPath;
                outputBaseDir = (state.env && state.env.projectDir) || path.dirname(mediaPath);
                outputBaseName = path.basename(mediaPath, path.extname(mediaPath));
            }

            state.outputBaseDir = outputBaseDir;
            state.outputBaseName = outputBaseName;

            var selectedAccent = qs("accentSelect").value;
            var selectedModel = qs("modelSelect").value;
            if ((selectedAccent === "roman-ur" || selectedAccent === "ur" || selectedAccent === "auto") && isEnglishOnlyModel(selectedModel)) {
                throw new Error("'" + selectedModel + "' is English-only. Select a multilingual model (small, medium, large-v3-turbo, or large-v3) for Urdu.");
            }

            var args = [
                "--transcribe",
                "--mode", state.mode,
                "--input", inputArg,
                "--model", selectedModel,
                "--accent", selectedAccent,
                "--vocab", qs("vocabInput").value.trim()
            ];
            if (qs("britishSpellingCheckbox").checked) args.push("--british-spelling");
            if (qs("cleanAudioCheckbox").checked) args.push("--clean-audio");
            if (qs("vadCheckbox").checked) args.push("--vad");
            if (qs("offlineOnlyCheckbox").checked) args.push("--offline-only");

            var done = await runPython(args, function (ev) {
                if (ev.type === "progress") {
                    setProcessing(true, ev.percent, ev.message, true);
                }
            }, true);

            state.transcript = Array.isArray(done.transcript) ? done.transcript : [];
            state.selectedSegmentId = state.transcript.length > 0 ? state.transcript[0].id : null;
            setProcessing(false);
            setWorkflowState("transcript_ready");
            renderTranscriptEditor();
            showBanner(
                "transcriptStatusBanner",
                "success",
                "Transcript ready",
                state.transcript.length + (state.transcript.length === 1 ? " segment" : " segments")
            );
            await refreshStatus();
        } catch (err) {
            setProcessing(false);
            if (err && err.message === "CANCELLED_BY_USER") {
                setWorkflowState(state.transcript.length > 0 ? "transcript_ready" : "initial");
                showBanner("transcriptStatusBanner", "", "");
            } else {
                setWorkflowState(state.transcript.length > 0 ? "transcript_ready" : "initial");
                showBanner("transcriptStatusBanner", "error", err.message);
            }
        } finally {
            if (tempTimelineJson && fs.existsSync(tempTimelineJson)) {
                try { fs.unlinkSync(tempTimelineJson); } catch (ignore) {}
            }
        }
    }

    async function writeAndImportCaptions(importToPremiere) {
        if (state.busy || !state.captions || state.captions.length === 0) return;
        showBanner("captionsStatusBanner", "", "");

        var srtContent = Engine.cuesToSrt(state.captions);
        if (!srtContent.trim()) {
            showBanner("captionsStatusBanner", "error", "All caption lines are empty.");
            return;
        }

        setWorkflowState("generating_captions");
        showBanner("captionsStatusBanner", "success", "Creating caption track in Premiere Pro...");
        try {
            var srtPath = buildSrtOutputPath(state.outputBaseDir, state.outputBaseName);
            fs.writeFileSync(srtPath, srtContent, "utf8");
            state.lastSrtPath = srtPath;

            var count = state.captions.filter(function (c) {
                return String(c.text || "").trim().length > 0;
            }).length;

            if (!importToPremiere) {
                setWorkflowState("completed");
                showBanner("captionsStatusBanner", "success", "Saved " + count + " captions to " + path.basename(srtPath), count + " captions");
                return;
            }

            var importRes = await evalJSX("OfflineSubtitles.importSrtToSequence(" + JSON.stringify(srtPath) + ", 0)");
            setWorkflowState("completed");
            if (!importRes || !importRes.ok) {
                showBanner(
                    "captionsStatusBanner",
                    "error",
                    "Saved SRT at " + srtPath + " — " + ((importRes && importRes.error) || "drag from 'Offline Subtitles' bin onto a caption track.")
                );
            } else {
                showBanner(
                    "captionsStatusBanner",
                    "success",
                    "Captions added to '" + importRes.sequenceName + "'",
                    count + " captions"
                );
            }
        } catch (err) {
            setWorkflowState("completed");
            showBanner("captionsStatusBanner", "error", err.message);
        }
    }

    async function handleCreateCaptionsFromConfig() {
        var captions = Engine.buildCaptionsFromTranscript(state.transcript, state.captionSettings, state.seqFps);
        if (captions.length === 0) {
            showBanner("captionsStatusBanner", "error", "No caption text available to generate.");
            switchTab("captions", "list");
            return;
        }

        state.captions = captions;
        renderCaptionsListView();
        switchTab("captions", "list");
        await writeAndImportCaptions(true);
    }

    function handleTranscriptReplaceAll() {
        var findText = qs("tFindInput").value;
        var replaceText = qs("tReplaceInput").value;
        if (!findText || state.transcript.length === 0) return;

        var changed = 0;
        for (var i = 0; i < state.transcript.length; i++) {
            var block = state.transcript[i];
            var orig = String(block.text || "");
            if (orig.indexOf(findText) !== -1) {
                if (Array.isArray(block.words) && block.words.length > 0 && findText.indexOf(" ") === -1 && replaceText.indexOf(" ") === -1) {
                    for (var w = 0; w < block.words.length; w++) {
                        if (block.words[w].word.indexOf(findText) !== -1) {
                            block.words[w].word = block.words[w].word.split(findText).join(replaceText);
                        }
                    }
                    syncBlockTextFromWords(block);
                } else {
                    block.text = orig.split(findText).join(replaceText);
                    block.words = Engine.mapTextToWords(block.text, block.start, block.end);
                    block.dirty = false;
                }
                changed++;
            }
        }
        renderTranscriptEditor();
        if (changed > 0) {
            showBanner("transcriptStatusBanner", "success", "Updated " + changed + " segment(s)", state.transcript.length + " segments");
        }
    }

    async function handleDownloadModel() {
        if (state.busy) return;
        showBanner("transcriptStatusBanner", "", "");
        setWorkflowState("transcribing");
        var model = qs("modelSelect").value;
        setProcessing(true, 8, "Downloading '" + model + "' for offline use...", true);
        try {
            var res = await runPython(["--download-model", model], function (ev) {
                if (ev.type === "progress") setProcessing(true, ev.percent, ev.message, true);
            }, true);
            state.cachedModels = res.cached_models || state.cachedModels;
            updateModelCacheBadge();
            setProcessing(false);
            setWorkflowState(state.transcript.length > 0 ? "transcript_ready" : "initial");
            showBanner("transcriptStatusBanner", "success", res.message || ("Model '" + model + "' cached offline."));
        } catch (err) {
            setProcessing(false);
            setWorkflowState(state.transcript.length > 0 ? "transcript_ready" : "initial");
            if (err.message !== "CANCELLED_BY_USER") {
                showBanner("transcriptStatusBanner", "error", err.message);
            }
        }
    }

    async function handleBrowseMedia() {
        try {
            var res = await evalJSX("OfflineSubtitles.browseMediaFile()");
            if (res && res.ok && res.path) {
                qs("mediaFilePath").value = res.path;
            }
        } catch (err) {
            showBanner("transcriptStatusBanner", "error", err.message);
        }
    }

    async function handleImportExistingSrt() {
        if (state.busy) return;
        showBanner("captionsStatusBanner", "", "");
        try {
            var picked = await evalJSX("OfflineSubtitles.browseSrtFile()");
            if (!picked || !picked.ok || !picked.path) return;
            state.lastSrtPath = picked.path;
            var res = await evalJSX("OfflineSubtitles.importSrtToSequence(" + JSON.stringify(picked.path) + ", 0)");
            if (!res || !res.ok) {
                throw new Error((res && res.error) || "Failed to import SRT.");
            }
            showBanner("captionsStatusBanner", "success", "Imported '" + res.fileName + "' onto '" + res.sequenceName + "'");
        } catch (err) {
            showBanner("captionsStatusBanner", "error", err.message);
        }
    }

    function bindEvents() {
        document.querySelectorAll(".nav-tab").forEach(function (btn) {
            btn.addEventListener("click", function () {
                var target = btn.getAttribute("data-tab");
                if (target === "captions") {
                    switchTab("captions", state.captions.length > 0 ? "list" : "configure");
                } else {
                    switchTab(target);
                }
            });
        });

        qs("headerSettingsBtn").addEventListener("click", function () {
            var drawer = qs("settingsDrawer");
            var open = drawer.classList.toggle("hidden") === false;
            qs("headerSettingsBtn").classList.toggle("is-active", open);
        });

        qs("refreshBtn").addEventListener("click", refreshStatus);

        document.querySelectorAll(".segmented-control .seg-option").forEach(function (btn) {
            btn.addEventListener("click", function () {
                document.querySelectorAll(".segmented-control .seg-option").forEach(function (b) {
                    b.classList.remove("is-active");
                });
                btn.classList.add("is-active");
                state.mode = btn.getAttribute("data-mode");
                qs("filePickerRow").classList.toggle("hidden", state.mode !== "file");
                updateTranscribeButtonLabel();
            });
        });

        qs("toggleAdvancedBtn").addEventListener("click", function () {
            var panel = qs("advancedSettingsPanel");
            var isOpen = panel.classList.toggle("hidden") === false;
            qs("toggleAdvancedBtn").classList.toggle("is-open", isOpen);
            qs("toggleAdvancedBtn").setAttribute("aria-expanded", isOpen ? "true" : "false");
        });

        qs("accentSelect").addEventListener("change", ensureMultilingualModelIfNeeded);
        qs("modelSelect").addEventListener("change", updateModelCacheBadge);
        qs("browseMediaBtn").addEventListener("click", handleBrowseMedia);
        qs("downloadModelBtn").addEventListener("click", handleDownloadModel);
        qs("transcribeBtn").addEventListener("click", handleTranscribe);

        qs("cancelTranscribeBtn").addEventListener("click", function () {
            if (state.activeChildProc) {
                state.cancelledByUser = true;
                try { state.activeChildProc.kill(); } catch (ignore) {}
            }
        });

        qs("toggleSearchBtn").addEventListener("click", function () {
            var bar = qs("transcriptSearchBar");
            var open = bar.classList.toggle("hidden") === false;
            if (open) qs("tFindInput").focus();
        });

        qs("tFindInput").addEventListener("input", function () {
            state.searchQuery = qs("tFindInput").value;
            renderTranscriptEditor();
        });
        qs("tReplaceAllBtn").addEventListener("click", handleTranscriptReplaceAll);

        qs("askClearTranscriptBtn").addEventListener("click", function () {
            qs("clearConfirmBar").classList.remove("hidden");
        });
        qs("cancelClearBtn").addEventListener("click", function () {
            qs("clearConfirmBar").classList.add("hidden");
        });
        qs("confirmClearBtn").addEventListener("click", function () {
            qs("clearConfirmBar").classList.add("hidden");
            state.transcript = [];
            state.selectedSegmentId = null;
            state.pendingDeleteSegmentIdx = null;
            state.searchQuery = "";
            qs("tFindInput").value = "";
            renderTranscriptEditor();
            showBanner("transcriptStatusBanner", "", "");
            setWorkflowState("initial");
        });

        qs("followPlayheadCheckbox").addEventListener("change", function () {
            if (qs("followPlayheadCheckbox").checked) {
                startPlayheadWatcher();
            } else {
                stopPlayheadWatcher();
                if (state.lastActiveWordEl) {
                    state.lastActiveWordEl.classList.remove("is-active-word");
                    state.lastActiveWordEl = null;
                }
            }
        });

        qs("openCreateCaptionsBtn").addEventListener("click", function () {
            if (state.transcript.length === 0) return;
            switchTab("captions", "configure");
        });

        /* Dynamic Create Captions Workspace controls */
        qs("presetSelect").addEventListener("change", function () {
            var key = qs("presetSelect").value;
            if (key !== "custom") {
                applyPreset(key);
            }
        });

        function bindStudioSlider(rangeId, settingKey) {
            qs(rangeId).addEventListener("input", function () {
                state.captionSettings[settingKey] = Number(qs(rangeId).value);
                syncCaptionControlsFromState();
                updateLivePreview();
            });
        }
        bindStudioSlider("maxCharsRange", "maxChars");
        bindStudioSlider("minDurRange", "minDuration");
        bindStudioSlider("gapFramesRange", "gapFrames");
        bindStudioSlider("syncOffsetRange", "syncOffsetMs");

        document.querySelectorAll(".layout-segmented .seg-option").forEach(function (btn) {
            btn.addEventListener("click", function () {
                state.captionSettings.lines = Number(btn.getAttribute("data-lines"));
                syncCaptionControlsFromState();
                updateLivePreview();
            });
        });

        qs("resetCaptionPresetBtn").addEventListener("click", function () {
            applyPreset("subtitle_default");
        });
        qs("cancelCaptionConfigBtn").addEventListener("click", function () {
            if (state.captions.length > 0) {
                switchTab("captions", "list");
            } else {
                switchTab("transcript");
                setWorkflowState(state.transcript.length > 0 ? "transcript_ready" : "initial");
            }
        });
        qs("confirmCreateCaptionsBtn").addEventListener("click", handleCreateCaptionsFromConfig);

        qs("reconfigureCaptionsBtn").addEventListener("click", function () {
            if (state.transcript.length === 0) {
                showBanner("captionsStatusBanner", "error", "Transcribe audio in the Transcript tab first to configure captions.");
                return;
            }
            switchTab("captions", "configure");
        });

        qs("applyCaptionsBtn").addEventListener("click", function () {
            writeAndImportCaptions(true);
        });
        qs("saveSrtOnlyBtn").addEventListener("click", function () {
            writeAndImportCaptions(false);
        });
        qs("importSrtBtn").addEventListener("click", handleImportExistingSrt);
        qs("openFolderBtn").addEventListener("click", function () {
            if (!state.lastSrtPath) return;
            childProcess.spawn("explorer.exe", ["/select," + state.lastSrtPath], { detached: true });
        });

        /* Dead Spaces (Silence Removal) controls */
        document.querySelectorAll("#silenceScopeGroup .seg-option").forEach(function (btn) {
            btn.addEventListener("click", function () {
                document.querySelectorAll("#silenceScopeGroup .seg-option").forEach(function (b) {
                    b.classList.remove("is-active");
                });
                btn.classList.add("is-active");
                state.silenceMode = btn.getAttribute("data-silence-mode");
                if (state.silenceMode === "inout" && !state.busy) {
                    refreshStatus();
                }
            });
        });

        qs("silenceDbRange").addEventListener("input", function () {
            qs("silenceDbVal").textContent = qs("silenceDbRange").value + " dB";
        });
        qs("minSilenceRange").addEventListener("input", function () {
            qs("minSilenceVal").textContent = Number(qs("minSilenceRange").value).toFixed(2).replace(/0$/, "") + "s";
        });
        qs("padMsRange").addEventListener("input", function () {
            qs("padMsVal").textContent = qs("padMsRange").value + " ms";
        });

        qs("detectSilencesBtn").addEventListener("click", handleDetectSilences);
        qs("selectAllSilencesBtn").addEventListener("click", function () {
            state.silences.forEach(function (s) { s.checked = true; });
            renderSilenceList();
        });
        qs("selectNoSilencesBtn").addEventListener("click", function () {
            state.silences.forEach(function (s) { s.checked = false; });
            renderSilenceList();
        });
        qs("askDeleteSilencesBtn").addEventListener("click", function () {
            var n = countCheckedSilences();
            if (n === 0) return;
            var inCopy = !!qs("duplicateSeqCheckbox").checked;
            qs("silenceConfirmText").textContent = "Cut " + n + " dead space" + (n === 1 ? "" : "s") + (inCopy ? " in cloned copy?" : " from active sequence?");
            qs("silenceConfirmBar").classList.remove("hidden");
        });
        qs("cancelDeleteSilencesBtn").addEventListener("click", function () {
            qs("silenceConfirmBar").classList.add("hidden");
        });
        qs("confirmDeleteSilencesBtn").addEventListener("click", handleDeleteDeadSpaces);

        /* Keyboard Escape closes dismissible drawers/confirmations/config view */
        document.addEventListener("keydown", function (e) {
            if (e.key !== "Escape") return;
            if (!qs("settingsDrawer").classList.contains("hidden")) {
                qs("settingsDrawer").classList.add("hidden");
                qs("headerSettingsBtn").classList.remove("is-active");
                return;
            }
            if (!qs("clearConfirmBar").classList.contains("hidden")) {
                qs("clearConfirmBar").classList.add("hidden");
                return;
            }
            if (!qs("silenceConfirmBar").classList.contains("hidden")) {
                qs("silenceConfirmBar").classList.add("hidden");
                return;
            }
            if (!qs("transcriptSearchBar").classList.contains("hidden")) {
                qs("transcriptSearchBar").classList.add("hidden");
                return;
            }
            if (state.activeTab === "captions" && !qs("captionConfigView").classList.contains("hidden")) {
                qs("cancelCaptionConfigBtn").click();
            }
        });
    }

    function countCheckedSilences() {
        var count = 0;
        for (var i = 0; i < state.silences.length; i++) {
            if (state.silences[i].checked) count++;
        }
        return count;
    }

    function updateSilenceSummary() {
        var checkedCount = 0;
        var savedSec = 0.0;
        for (var i = 0; i < state.silences.length; i++) {
            if (state.silences[i].checked) {
                checkedCount++;
                savedSec += Number(state.silences[i].duration) || 0;
            }
        }
        qs("silenceSummaryLabel").textContent = checkedCount + " pauses \u2022 saves " + savedSec.toFixed(1) + "s";
        qs("askDeleteSilencesBtn").disabled = state.busy || checkedCount === 0;
    }

    function renderSilenceList() {
        var section = qs("silenceResultsSection");
        var list = qs("silenceList");
        list.innerHTML = "";
        qs("silenceConfirmBar").classList.add("hidden");

        if (!state.silences || state.silences.length === 0) {
            section.classList.add("hidden");
            updateSilenceSummary();
            return;
        }

        section.classList.remove("hidden");
        state.silences.forEach(function (sil) {
            var row = document.createElement("div");
            row.className = "silence-row";
            row.setAttribute("role", "listitem");

            var left = document.createElement("div");
            left.className = "silence-row-left";

            var cb = document.createElement("input");
            cb.type = "checkbox";
            cb.checked = !!sil.checked;
            cb.title = "Include this pause in deletion";
            cb.addEventListener("change", function () {
                sil.checked = cb.checked;
                updateSilenceSummary();
            });

            var timeBtn = document.createElement("button");
            timeBtn.type = "button";
            timeBtn.className = "time-jump";
            timeBtn.title = "Jump Premiere playhead to this pause";
            timeBtn.textContent =
                Engine.formatSmpte(sil.start, state.seqFps) + " \u2013 " + Engine.formatSmpte(sil.end, state.seqFps);
            timeBtn.addEventListener("click", function () {
                evalJSX("OfflineSubtitles.seekToSeconds(" + Number(sil.start) + ")").catch(function () {});
            });

            left.appendChild(cb);
            left.appendChild(timeBtn);

            var dur = document.createElement("span");
            dur.className = "silence-dur";
            dur.textContent = Number(sil.duration).toFixed(2) + "s";

            row.appendChild(left);
            row.appendChild(dur);
            list.appendChild(row);
        });

        updateSilenceSummary();
    }

    async function handleDetectSilences() {
        if (state.busy) return;
        showBanner("silenceStatusBanner", "", "");
        qs("silenceConfirmBar").classList.add("hidden");
        setWorkflowState("transcribing");
        qs("detectSilencesBtn").textContent = "Scanning...";

        var tempTimelineJson = "";
        try {
            var seqData = await evalJSX("OfflineSubtitles.getSequenceAudioData(" + JSON.stringify(state.silenceMode) + ")");
            if (!seqData || !seqData.ok) {
                throw new Error((seqData && seqData.error) || "Could not read active sequence.");
            }
            if (!seqData.clips || seqData.clips.length === 0) {
                throw new Error(
                    state.silenceMode === "inout"
                        ? "No unmuted audio clips overlap your In/Out range."
                        : "No unmuted audio clips with source files found in active sequence."
                );
            }

            state.seqFps = Number(seqData.fps) || state.seqFps;
            tempTimelineJson = path.join(os.tmpdir(), "ppro_silence_" + Date.now() + ".json");
            fs.writeFileSync(tempTimelineJson, JSON.stringify(seqData), "utf8");

            var args = [
                "--detect-silence",
                "--mode", state.silenceMode,
                "--input", tempTimelineJson,
                "--silence-db", String(qs("silenceDbRange").value),
                "--min-silence", String(qs("minSilenceRange").value),
                "--pad-ms", String(qs("padMsRange").value)
            ];

            var res = await runPython(args, null, true);
            state.silences = (res.silences || []).map(function (s) {
                return {
                    id: s.id,
                    start: s.start,
                    end: s.end,
                    duration: s.duration,
                    checked: true
                };
            });

            setWorkflowState("initial");
            renderSilenceList();
            if (state.silences.length === 0) {
                showBanner("silenceStatusBanner", "success", "No dead spaces found at " + qs("silenceDbRange").value + " dB / " + qs("minSilenceRange").value + "s.");
            } else {
                showBanner(
                    "silenceStatusBanner",
                    "success",
                    "Found " + state.silences.length + " dead space" + (state.silences.length === 1 ? "" : "s"),
                    "saves " + Number(res.total_saved || 0).toFixed(1) + "s"
                );
            }
        } catch (err) {
            setWorkflowState("initial");
            if (err.message !== "CANCELLED_BY_USER") {
                showBanner("silenceStatusBanner", "error", err.message);
            }
        } finally {
            qs("detectSilencesBtn").textContent = "Detect Dead Spaces";
            if (tempTimelineJson && fs.existsSync(tempTimelineJson)) {
                try { fs.unlinkSync(tempTimelineJson); } catch (ignore) {}
            }
        }
    }

    async function handleDeleteDeadSpaces() {
        if (state.busy) return;
        var cuts = [];
        for (var i = 0; i < state.silences.length; i++) {
            if (state.silences[i].checked) {
                cuts.push({ start: state.silences[i].start, end: state.silences[i].end });
            }
        }
        if (cuts.length === 0) return;

        qs("silenceConfirmBar").classList.add("hidden");
        showBanner("silenceStatusBanner", "", "");
        setWorkflowState("generating_captions");
        qs("askDeleteSilencesBtn").textContent = "Cutting...";

        try {
            var dupFirst = !!qs("duplicateSeqCheckbox").checked;
            var res = await evalJSX("OfflineSubtitles.deleteDeadSpaces(" + JSON.stringify(cuts) + ", " + dupFirst + ")");
            if (!res || !res.ok) {
                throw new Error((res && res.error) || "Failed to delete dead spaces.");
            }

            state.silences = [];
            renderSilenceList();
            setWorkflowState("completed");
            showBanner(
                "silenceStatusBanner",
                "success",
                "Removed " + res.cutCount + " dead spaces on '" + res.sequenceName + "'",
                "saved " + Number(res.savedSeconds || 0).toFixed(1) + "s"
            );
            await refreshStatus();
        } catch (err) {
            setWorkflowState("initial");
            showBanner("silenceStatusBanner", "error", err.message);
        } finally {
            qs("askDeleteSilencesBtn").textContent = "Delete Dead Spaces";
        }
    }

    document.addEventListener("DOMContentLoaded", function () {
        bindEvents();
        updateTranscribeButtonLabel();
        syncCaptionControlsFromState();
        updateLivePreview();
        refreshStatus();
    });
})();
