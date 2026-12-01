/* Pure captioning, preset, timing, and SRT formatting engine (zero DOM dependencies). */
(function (global) {
    "use strict";

    var PRESETS = {
        subtitle_default: {
            label: "Subtitle default (42 chars, Double)",
            maxChars: 42,
            minDuration: 3.0,
            gapFrames: 0,
            syncOffsetMs: -120,
            lines: 2
        },
        reels_short: {
            label: "Short / Reels (20 chars, Single)",
            maxChars: 20,
            minDuration: 1.0,
            gapFrames: 0,
            syncOffsetMs: -120,
            lines: 1
        },
        bbc_broadcast: {
            label: "UK Broadcast (37 chars, Double)",
            maxChars: 37,
            minDuration: 2.5,
            gapFrames: 2,
            syncOffsetMs: -120,
            lines: 2
        }
    };

    function pad2(n) {
        return n < 10 ? "0" + n : String(n);
    }

    function pad3(n) {
        if (n < 10) return "00" + n;
        if (n < 100) return "0" + n;
        return String(n);
    }

    function formatSmpte(seconds, fps) {
        var safeFps = Math.max(1, Math.round(fps || 25));
        var total = Math.max(0, Number(seconds) || 0);
        var wholeSecs = Math.floor(total);
        var frames = Math.min(safeFps - 1, Math.floor((total - wholeSecs) * safeFps));
        var hrs = Math.floor(wholeSecs / 3600);
        var mins = Math.floor((wholeSecs % 3600) / 60);
        var secs = wholeSecs % 60;
        return pad2(hrs) + ":" + pad2(mins) + ":" + pad2(secs) + ":" + pad2(frames);
    }

    function formatSrtTime(seconds) {
        var msTotal = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
        var hours = Math.floor(msTotal / 3600000);
        var rem = msTotal % 3600000;
        var minutes = Math.floor(rem / 60000);
        rem = rem % 60000;
        var secs = Math.floor(rem / 1000);
        var ms = rem % 1000;
        return pad2(hours) + ":" + pad2(minutes) + ":" + pad2(secs) + "," + pad3(ms);
    }

    function joinCleanWords(tokens) {
        return tokens.join(" ").replace(/\s+([,.!?;:])/g, "$1").trim();
    }

    function mapTextToWords(text, start, end) {
        var tokens = String(text || "").trim().split(/\s+/).filter(Boolean);
        if (tokens.length === 0) return [];
        var s = Number(start) || 0;
        var e = Math.max(s + 0.2, Number(end) || s + 1.0);
        var span = e - s;
        var totalWeight = tokens.reduce(function (acc, t) {
            return acc + Math.max(1, t.length);
        }, 0);
        var cursor = s;
        var mapped = [];
        for (var k = 0; k < tokens.length; k++) {
            var weight = Math.max(1, tokens[k].length);
            var dur = (span * weight) / totalWeight;
            mapped.push({
                word: tokens[k],
                start: Number(cursor.toFixed(3)),
                end: Number((cursor + dur).toFixed(3))
            });
            cursor += dur;
        }
        return mapped;
    }

    function extractTimedWords(transcriptBlocks) {
        var words = [];
        for (var i = 0; i < transcriptBlocks.length; i++) {
            var b = transcriptBlocks[i];
            var text = String(b.text || "").trim();
            if (!text) continue;

            if (!b.dirty && Array.isArray(b.words) && b.words.length > 0) {
                for (var w = 0; w < b.words.length; w++) {
                    words.push({
                        word: b.words[w].word,
                        start: Number(b.words[w].start),
                        end: Number(b.words[w].end)
                    });
                }
                continue;
            }

            var remapped = mapTextToWords(text, b.start, b.end);
            for (var r = 0; r < remapped.length; r++) {
                words.push(remapped[r]);
            }
        }
        return words;
    }

    function wrapTokensStrict(tokens, maxChars, maxLines) {
        var joined = joinCleanWords(tokens);
        if (!joined) return "";
        if (joined.length <= maxChars) {
            return joined;
        }
        if (maxLines <= 1) {
            return tokens.length === 1 ? joined : null;
        }

        var parts = joined.split(" ");
        if (parts.length < 2) {
            return joined;
        }

        var bestSplit = null;
        var bestScore = Infinity;
        for (var k = 1; k < parts.length; k++) {
            var line1 = parts.slice(0, k).join(" ");
            var line2 = parts.slice(k).join(" ");
            if (line1.length <= maxChars && line2.length <= maxChars) {
                var diff = Math.abs(line1.length - line2.length);
                var punctBonus = /[,.;:!?]$/.test(line1) ? -6 : 0;
                var score = diff + punctBonus;
                if (score < bestScore) {
                    bestScore = score;
                    bestSplit = line1 + "\n" + line2;
                }
            }
        }
        return bestSplit;
    }

    function buildCaptionsFromTranscript(transcriptBlocks, opts, seqFps) {
        var words = extractTimedWords(transcriptBlocks);
        if (words.length === 0) return [];

        var maxChars = Math.max(12, Math.min(80, Number(opts.maxChars) || 42));
        var maxLines = Number(opts.lines) === 1 ? 1 : 2;
        var minDur = Math.max(0.5, Math.min(10.0, Number(opts.minDuration) || 3.0));
        var maxCapDur = Math.max(6.0, minDur * 2.2);
        var gapSeconds = Math.max(0, Number(opts.gapFrames) || 0) / Math.max(1, seqFps || 25);

        var cues = [];
        var buf = [];
        var bufStart = words[0].start;
        var bufEnd = words[0].end;

        function flushBuffer() {
            if (buf.length === 0) return;
            var wrapped = wrapTokensStrict(buf, maxChars, maxLines);
            if (!wrapped) {
                wrapped = joinCleanWords(buf);
            }
            if (wrapped) {
                cues.push({
                    start: bufStart,
                    end: Math.max(bufEnd, bufStart + 0.25),
                    text: wrapped
                });
            }
            buf = [];
        }

        for (var i = 0; i < words.length; i++) {
            var w = words[i];
            if (buf.length === 0) {
                bufStart = w.start;
                bufEnd = w.end;
                buf.push(w.word);
                continue;
            }

            var candidateTokens = buf.concat([w.word]);
            var fitsLines = wrapTokensStrict(candidateTokens, maxChars, maxLines) !== null;
            var nextDur = w.end - bufStart;
            var curDur = bufEnd - bufStart;
            var prevToken = buf[buf.length - 1];
            var endedSentence = /[.!?]$/.test(prevToken);
            var endedClause = /[,;:]$/.test(prevToken);
            var pauseGap = w.start - bufEnd;

            var overflowsMaxDur = nextDur > maxCapDur;
            var sentenceBreak = endedSentence && (curDur >= 0.8 || buf.length >= 2);
            var pauseBreak = pauseGap >= 0.45 && curDur >= 0.7;
            var clausePauseBreak = endedClause && pauseGap >= 0.25 && curDur >= 1.2;

            if (!fitsLines || overflowsMaxDur || sentenceBreak || pauseBreak || clausePauseBreak) {
                flushBuffer();
                bufStart = w.start;
                bufEnd = w.end;
                buf.push(w.word);
            } else {
                buf.push(w.word);
                bufEnd = w.end;
            }
        }
        flushBuffer();

        for (var c = 0; c < cues.length - 1; c++) {
            var curr = cues[c];
            var next = cues[c + 1];
            var curLen = curr.end - curr.start;
            if (curLen < minDur) {
                var targetEnd = Math.min(curr.start + minDur, next.start - gapSeconds);
                if (targetEnd > curr.end) {
                    curr.end = targetEnd;
                }
            }
            if (gapSeconds > 0 && next.start - curr.end < gapSeconds) {
                curr.end = Math.max(curr.start + 0.2, next.start - gapSeconds);
            } else if (curr.end > next.start) {
                curr.end = Math.max(curr.start + 0.2, next.start);
            }
        }

        var syncOffsetSec = (Number(opts.syncOffsetMs) || 0) / 1000.0;
        if (syncOffsetSec !== 0) {
            for (var s = 0; s < cues.length; s++) {
                cues[s].start = Math.max(0.0, cues[s].start + syncOffsetSec);
                cues[s].end = Math.max(cues[s].start + 0.2, cues[s].end + syncOffsetSec);
            }
            for (var k = 0; k < cues.length - 1; k++) {
                var maxEnd = cues[k + 1].start - gapSeconds;
                if (cues[k].end > maxEnd) {
                    cues[k].end = Math.max(cues[k].start + 0.05, maxEnd);
                }
            }
        }

        return cues;
    }

    function cuesToSrt(cues) {
        var blocks = [];
        var idx = 1;
        for (var i = 0; i < cues.length; i++) {
            var cue = cues[i];
            var text = String(cue.text || "").trim();
            if (!text) continue;
            blocks.push(
                idx + "\n" +
                formatSrtTime(cue.start) + " --> " + formatSrtTime(cue.end) + "\n" +
                text
            );
            idx++;
        }
        return blocks.join("\n\n") + (blocks.length ? "\n" : "");
    }

    function matchPresetKey(settings) {
        var keys = Object.keys(PRESETS);
        for (var i = 0; i < keys.length; i++) {
            var p = PRESETS[keys[i]];
            if (
                Number(settings.maxChars) === p.maxChars &&
                Number(settings.minDuration) === p.minDuration &&
                Number(settings.gapFrames) === p.gapFrames &&
                Number(settings.syncOffsetMs) === p.syncOffsetMs &&
                Number(settings.lines) === p.lines
            ) {
                return keys[i];
            }
        }
        return "custom";
    }

    var api = {
        PRESETS: PRESETS,
        formatSmpte: formatSmpte,
        formatSrtTime: formatSrtTime,
        joinCleanWords: joinCleanWords,
        mapTextToWords: mapTextToWords,
        extractTimedWords: extractTimedWords,
        wrapTokensStrict: wrapTokensStrict,
        buildCaptionsFromTranscript: buildCaptionsFromTranscript,
        cuesToSrt: cuesToSrt,
        matchPresetKey: matchPresetKey
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    }
    global.CaptionEngine = api;
})(typeof window !== "undefined" ? window : globalThis);
