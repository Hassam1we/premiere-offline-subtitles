/* Pure ES3 ExtendScript bridge for Offline Subtitles CEP Extension */
if (typeof OfflineSubtitles === "undefined") {
    OfflineSubtitles = {};
}

(function (ns) {
    var TICKS_PER_SECOND = 254016000000;

    function escapeJsonString(str) {
        if (str === null || str === undefined) {
            return "";
        }
        return String(str)
            .replace(/\\/g, "\\\\")
            .replace(/"/g, '\\"')
            .replace(/\r/g, "\\r")
            .replace(/\n/g, "\\n")
            .replace(/\t/g, "\\t");
    }

    function toJson(val) {
        var t = typeof val;
        if (val === null || val === undefined) {
            return "null";
        }
        if (t === "number" || t === "boolean") {
            return isFinite(val) ? String(val) : "null";
        }
        if (t === "string") {
            return '"' + escapeJsonString(val) + '"';
        }
        if (val instanceof Array) {
            var arrParts = [];
            for (var i = 0; i < val.length; i++) {
                arrParts.push(toJson(val[i]));
            }
            return "[" + arrParts.join(",") + "]";
        }
        var objParts = [];
        for (var k in val) {
            if (val.hasOwnProperty(k)) {
                objParts.push('"' + escapeJsonString(k) + '":' + toJson(val[k]));
            }
        }
        return "{" + objParts.join(",") + "}";
    }

    function getParentDir(filePath) {
        if (!filePath) {
            return "";
        }
        var normalized = String(filePath).replace(/\\/g, "/");
        var idx = normalized.lastIndexOf("/");
        if (idx <= 0) {
            return "";
        }
        return normalized.substring(0, idx);
    }

    function getSequenceFps(seq) {
        try {
            if (seq && seq.timebase) {
                var tb = Number(seq.timebase);
                if (!isNaN(tb) && tb > 0) {
                    return TICKS_PER_SECOND / tb;
                }
            }
        } catch (ignore) {}
        try {
            if (seq && typeof seq.getSettings === "function") {
                var settings = seq.getSettings();
                if (settings && settings.videoFrameRate && settings.videoFrameRate.seconds > 0) {
                    return 1.0 / settings.videoFrameRate.seconds;
                }
            }
        } catch (ignore2) {}
        return 25.0;
    }

    function countSelectedClips(seq) {
        if (!seq) {
            return 0;
        }
        var selectedCount = 0;
        try {
            for (var v = 0; v < seq.videoTracks.numTracks; v++) {
                var vTrack = seq.videoTracks[v];
                for (var vc = 0; vc < vTrack.clips.numItems; vc++) {
                    var vClip = vTrack.clips[vc];
                    if (vClip && typeof vClip.isSelected === "function" && vClip.isSelected()) {
                        selectedCount++;
                    }
                }
            }
            for (var a = 0; a < seq.audioTracks.numTracks; a++) {
                var aTrack = seq.audioTracks[a];
                for (var ac = 0; ac < aTrack.clips.numItems; ac++) {
                    var aClip = aTrack.clips[ac];
                    if (aClip && typeof aClip.isSelected === "function" && aClip.isSelected()) {
                        selectedCount++;
                    }
                }
            }
        } catch (ignore) {}
        return selectedCount;
    }

    function findOrCreateBin(binName) {
        var root = app.project.rootItem;
        if (!root) {
            return null;
        }
        for (var i = 0; i < root.children.numItems; i++) {
            var child = root.children[i];
            if (child && child.name === binName && child.type === ProjectItemType.BIN) {
                return child;
            }
        }
        return root.createBin(binName);
    }

    function getSequenceEndSeconds(seq) {
        try {
            if (seq && seq.end) {
                var t = new Time();
                t.ticks = String(seq.end);
                if (!isNaN(t.seconds) && t.seconds > 0) {
                    return t.seconds;
                }
            }
        } catch (ignore) {}
        var maxEnd = 0;
        try {
            for (var a = 0; a < seq.audioTracks.numTracks; a++) {
                var track = seq.audioTracks[a];
                for (var c = 0; c < track.clips.numItems; c++) {
                    if (track.clips[c].end.seconds > maxEnd) {
                        maxEnd = track.clips[c].end.seconds;
                    }
                }
            }
        } catch (ignore2) {}
        return maxEnd;
    }

    function getSequenceInOut(seq) {
        var result = { hasInOut: false, inSeconds: 0.0, outSeconds: 0.0 };
        if (!seq) {
            return result;
        }
        try {
            var inT = typeof seq.getInPointAsTime === "function" ? seq.getInPointAsTime() : null;
            var outT = typeof seq.getOutPointAsTime === "function" ? seq.getOutPointAsTime() : null;
            var rawIn = inT ? Number(inT.seconds) : -1;
            var rawOut = outT ? Number(outT.seconds) : -1;

            var validIn = !isNaN(rawIn) && rawIn >= 0 && rawIn < 1e7;
            var validOut = !isNaN(rawOut) && rawOut > 0 && rawOut < 1e7;

            if (!validIn && !validOut) {
                return result;
            }
            var startSec = validIn ? rawIn : 0.0;
            var endSec = validOut ? rawOut : getSequenceEndSeconds(seq);
            if (endSec > startSec + 0.02) {
                result.hasInOut = true;
                result.inSeconds = startSec;
                result.outSeconds = endSec;
            }
        } catch (ignore) {}
        return result;
    }

    ns.getEnvironmentInfo = function () {
        try {
            var hasProject = !!app.project;
            var seq = hasProject ? app.project.activeSequence : null;
            var io = seq ? getSequenceInOut(seq) : { hasInOut: false, inSeconds: 0.0, outSeconds: 0.0 };
            return toJson({
                ok: true,
                appName: app.appName || "Premiere Pro",
                appVersion: app.version || "",
                hasProject: hasProject,
                projectPath: hasProject && app.project.path ? app.project.path : "",
                projectDir: hasProject && app.project.path ? getParentDir(app.project.path) : "",
                hasSequence: !!seq,
                sequenceName: seq ? seq.name : "",
                fps: seq ? getSequenceFps(seq) : 25.0,
                selectedCount: seq ? countSelectedClips(seq) : 0,
                hasInOut: io.hasInOut,
                inSeconds: io.inSeconds,
                outSeconds: io.outSeconds
            });
        } catch (e) {
            return toJson({ ok: false, error: e.toString() });
        }
    };

    ns.getSequenceAudioData = function (scope) {
        try {
            if (!app.project) {
                return toJson({ ok: false, error: "No Premiere Pro project is open." });
            }
            var seq = app.project.activeSequence;
            if (!seq) {
                return toJson({ ok: false, error: "No active sequence selected. Open a sequence on the timeline first." });
            }

            var onlySelected = scope === "selected";
            var onlyInOut = scope === "inout";
            var io = getSequenceInOut(seq);
            if (onlyInOut && !io.hasInOut) {
                return toJson({
                    ok: false,
                    error: "No In/Out points set on the active sequence. Press I and O on the timeline first."
                });
            }
            var timeOffset = onlyInOut ? io.inSeconds : 0.0;
            var selectedRanges = [];
            if (onlySelected) {
                for (var v = 0; v < seq.videoTracks.numTracks; v++) {
                    var vTrack = seq.videoTracks[v];
                    if (!vTrack) continue;
                    for (var vc = 0; vc < vTrack.clips.numItems; vc++) {
                        var vClip = vTrack.clips[vc];
                        if (vClip && typeof vClip.isSelected === "function" && vClip.isSelected()) {
                            selectedRanges.push({
                                start: vClip.start.seconds,
                                end: vClip.end.seconds
                            });
                        }
                    }
                }
            }

            function matchesSelectedVideoRange(aClip) {
                var aStart = aClip.start.seconds;
                var aEnd = aClip.end.seconds;
                for (var r = 0; r < selectedRanges.length; r++) {
                    var vr = selectedRanges[r];
                    if (Math.abs(aStart - vr.start) < 0.05 && Math.abs(aEnd - vr.end) < 0.05) {
                        return true;
                    }
                }
                return false;
            }

            var clips = [];
            var skippedClips = [];
            var audioTracks = seq.audioTracks;

            for (var t = 0; t < audioTracks.numTracks; t++) {
                var track = audioTracks[t];
                if (!track) {
                    continue;
                }
                if (typeof track.isMuted === "function" && track.isMuted()) {
                    continue;
                }
                var trackClips = track.clips;
                for (var c = 0; c < trackClips.numItems; c++) {
                    var clip = trackClips[c];
                    if (!clip || clip.disabled) {
                        continue;
                    }
                    if (onlySelected) {
                        var directSel = typeof clip.isSelected === "function" && clip.isSelected();
                        if (!directSel && !matchesSelectedVideoRange(clip)) {
                            continue;
                        }
                    }
                    var mediaPath = "";
                    if (clip.projectItem && typeof clip.projectItem.getMediaPath === "function") {
                        try {
                            mediaPath = clip.projectItem.getMediaPath();
                        } catch (ignore) {
                            mediaPath = "";
                        }
                    }
                    if (mediaPath && mediaPath !== "") {
                        var cStart = clip.start.seconds;
                        var cEnd = clip.end.seconds;
                        var cIn = clip.inPoint.seconds;
                        var cOut = clip.outPoint.seconds;

                        if (onlyInOut) {
                            var ovStart = Math.max(cStart, io.inSeconds);
                            var ovEnd = Math.min(cEnd, io.outSeconds);
                            if (ovEnd <= ovStart + 0.02) {
                                continue;
                            }
                            var cSpan = cEnd - cStart;
                            var sSpan = cOut - cIn;
                            if (cSpan > 0 && sSpan > 0) {
                                var r0 = (ovStart - cStart) / cSpan;
                                var r1 = (ovEnd - cStart) / cSpan;
                                cOut = cIn + r1 * sSpan;
                                cIn = cIn + r0 * sSpan;
                            }
                            cStart = ovStart - timeOffset;
                            cEnd = ovEnd - timeOffset;
                        }

                        clips.push({
                            name: clip.name || "",
                            path: mediaPath,
                            start: cStart,
                            end: cEnd,
                            inPoint: cIn,
                            outPoint: cOut
                        });
                    } else {
                        skippedClips.push(clip.name || ("Track " + (t + 1) + " Clip " + (c + 1)));
                    }
                }
            }

            return toJson({
                ok: true,
                sequenceName: seq.name || "Sequence",
                fps: getSequenceFps(seq),
                timeOffset: timeOffset,
                inSeconds: onlyInOut ? io.inSeconds : 0.0,
                outSeconds: onlyInOut ? io.outSeconds : 0.0,
                projectPath: app.project.path || "",
                projectDir: app.project.path ? getParentDir(app.project.path) : "",
                clips: clips,
                skippedClips: skippedClips
            });
        } catch (e) {
            return toJson({ ok: false, error: e.toString() });
        }
    };

    ns.browseMediaFile = function () {
        try {
            var selected = File.openDialog("Select Video or Audio File for Offline Subtitles");
            if (!selected) {
                return toJson({ ok: false, cancelled: true });
            }
            return toJson({ ok: true, path: selected.fsName });
        } catch (e) {
            return toJson({ ok: false, error: e.toString() });
        }
    };

    ns.browseSrtFile = function () {
        try {
            var selected = File.openDialog("Select SRT Subtitle File");
            if (!selected) {
                return toJson({ ok: false, cancelled: true });
            }
            return toJson({ ok: true, path: selected.fsName });
        } catch (e) {
            return toJson({ ok: false, error: e.toString() });
        }
    };

    ns.importSrtToSequence = function (srtPath, startOffsetSeconds) {
        try {
            if (!app.project) {
                return toJson({ ok: false, error: "No project is open." });
            }
            var seq = app.project.activeSequence;
            if (!seq) {
                return toJson({ ok: false, error: "No active sequence is open." });
            }

            var cleanPath = String(srtPath).replace(/\\/g, "/");
            var f = new File(cleanPath);
            if (!f.exists) {
                return toJson({ ok: false, error: "SRT file not found: " + srtPath });
            }

            var targetBin = findOrCreateBin("Offline Subtitles");
            if (!targetBin) {
                targetBin = app.project.rootItem;
            }

            var imported = app.project.importFiles([f.fsName], true, targetBin, false);
            if (!imported) {
                return toJson({ ok: false, error: "Premiere failed to import the SRT file." });
            }

            var fileName = cleanPath.substring(cleanPath.lastIndexOf("/") + 1);
            var captionItem = null;
            for (var i = targetBin.children.numItems - 1; i >= 0; i--) {
                var child = targetBin.children[i];
                if (child && child.name === fileName) {
                    captionItem = child;
                    break;
                }
            }

            if (!captionItem) {
                return toJson({
                    ok: false,
                    error: "Imported '" + fileName + "' but could not locate it in bin 'Offline Subtitles'."
                });
            }

            var offset = typeof startOffsetSeconds === "number" ? startOffsetSeconds : 0.0;
            var created = seq.createCaptionTrack(captionItem, offset);
            if (!created) {
                return toJson({
                    ok: false,
                    error: "createCaptionTrack returned false. You can still drag '" + fileName + "' from the 'Offline Subtitles' bin onto a caption track."
                });
            }

            return toJson({
                ok: true,
                fileName: fileName,
                sequenceName: seq.name
            });
        } catch (e) {
            return toJson({ ok: false, error: e.toString() });
        }
    };

    ns.seekToSeconds = function (seconds) {
        try {
            if (!app.project || !app.project.activeSequence) {
                return toJson({ ok: false, error: "No active sequence." });
            }
            var sec = Number(seconds);
            if (isNaN(sec) || sec < 0) {
                sec = 0;
            }
            var ticks = Math.round(sec * TICKS_PER_SECOND);
            app.project.activeSequence.setPlayerPosition(String(ticks));
            return toJson({ ok: true, seconds: sec });
        } catch (e) {
            return toJson({ ok: false, error: e.toString() });
        }
    };

    ns.getPlayerPositionSeconds = function () {
        try {
            if (!app.project || !app.project.activeSequence) {
                return toJson({ ok: false });
            }
            var pos = app.project.activeSequence.getPlayerPosition();
            var sec = pos && typeof pos.seconds === "number" ? pos.seconds : 0.0;
            return toJson({ ok: true, seconds: sec });
        } catch (e) {
            return toJson({ ok: false, error: e.toString() });
        }
    };

    ns.deleteDeadSpaces = function (cuts, duplicateFirst) {
        try {
            if (!app.project || !app.project.activeSequence) {
                return toJson({ ok: false, error: "No active sequence is open." });
            }
            if (!cuts || !(cuts instanceof Array) || cuts.length === 0) {
                return toJson({ ok: false, error: "No dead-space cuts provided." });
            }

            var targetSeq = app.project.activeSequence;
            var origIO = getSequenceInOut(targetSeq);
            if (duplicateFirst) {
                var origId = targetSeq.sequenceID || "";
                var origName = targetSeq.name || "Sequence";
                var existingIds = {};
                var existingNames = {};
                var beforeCount = app.project.sequences.numSequences;
                for (var sIdx = 0; sIdx < beforeCount; sIdx++) {
                    var existingSeq = app.project.sequences[sIdx];
                    if (existingSeq) {
                        if (existingSeq.sequenceID) {
                            existingIds[existingSeq.sequenceID] = true;
                        }
                        if (existingSeq.name) {
                            existingNames[existingSeq.name] = true;
                        }
                    }
                }

                var clonedOk = targetSeq.clone();
                if (!clonedOk) {
                    return toJson({ ok: false, error: "Failed to clone sequence before cutting." });
                }

                var clonedSeq = null;
                var afterCount = app.project.sequences.numSequences;
                for (var cIdx = 0; cIdx < afterCount; cIdx++) {
                    var cand = app.project.sequences[cIdx];
                    if (cand && cand.sequenceID && cand.sequenceID !== origId && !existingIds[cand.sequenceID]) {
                        clonedSeq = cand;
                        break;
                    }
                }
                if (!clonedSeq) {
                    return toJson({ ok: false, error: "Aborted safely: duplicated sequence could not be located." });
                }

                var baseCloneName = origName + " (No Silences)";
                var uniqueCloneName = baseCloneName;
                var suffixNum = 2;
                while (existingNames[uniqueCloneName]) {
                    uniqueCloneName = origName + " (No Silences " + suffixNum + ")";
                    suffixNum++;
                }
                clonedSeq.name = uniqueCloneName;

                if (typeof app.project.openSequence === "function" && clonedSeq.sequenceID) {
                    app.project.openSequence(clonedSeq.sequenceID);
                }
                app.project.activeSequence = clonedSeq;
                if (!app.project.activeSequence || app.project.activeSequence.sequenceID !== clonedSeq.sequenceID) {
                    return toJson({ ok: false, error: "Aborted safely: could not activate cloned sequence '" + uniqueCloneName + "'." });
                }
                targetSeq = clonedSeq;
                if (origIO.hasInOut) {
                    try {
                        if (typeof targetSeq.setInPoint === "function") targetSeq.setInPoint(origIO.inSeconds);
                        if (typeof targetSeq.setOutPoint === "function") targetSeq.setOutPoint(origIO.outSeconds);
                    } catch (ignoreCopyIo) {}
                }
            }

            var fps = getSequenceFps(targetSeq);
            var settings = typeof targetSeq.getSettings === "function" ? targetSeq.getSettings() : null;
            if (!settings || !settings.videoFrameRate) {
                return toJson({ ok: false, error: "Could not read sequence frame rate settings." });
            }

            var zeroTicks = 0;
            try {
                zeroTicks = Number(targetSeq.zeroPoint || "0");
                if (isNaN(zeroTicks)) zeroTicks = 0;
            } catch (ignoreZero) {
                zeroTicks = 0;
            }

            function secondsToTimecode(sec) {
                var t = new Time();
                t.ticks = String(Math.round(zeroTicks + sec * TICKS_PER_SECOND));
                return t.getFormatted(settings.videoFrameRate, settings.videoDisplayFormat);
            }

            // Snap cuts to exact sequence frames so video and audio stay in lockstep.
            var snapped = [];
            for (var i = 0; i < cuts.length; i++) {
                var sFrame = Math.round(Number(cuts[i].start) * fps);
                var eFrame = Math.round(Number(cuts[i].end) * fps);
                if (eFrame > sFrame) {
                    snapped.push({ sFrame: sFrame, eFrame: eFrame });
                }
            }
            if (snapped.length === 0) {
                return toJson({ ok: false, error: "All selected pauses were shorter than 1 frame." });
            }

            // Sort descending (back-to-front) so deleting later cuts never shifts earlier ones.
            snapped.sort(function (a, b) {
                return b.sFrame - a.sFrame;
            });

            // Merge any overlapping snapped ranges (still in descending order).
            var merged = [snapped[0]];
            for (var m = 1; m < snapped.length; m++) {
                var prev = merged[merged.length - 1];
                var cur = snapped[m];
                if (cur.eFrame >= prev.sFrame) {
                    prev.sFrame = Math.min(prev.sFrame, cur.sFrame);
                    prev.eFrame = Math.max(prev.eFrame, cur.eFrame);
                } else {
                    merged.push(cur);
                }
            }

            app.enableQE();
            var qeSeq = qe.project.getActiveSequence();
            if (duplicateFirst) {
                for (var qeTry = 0; qeTry < 6; qeTry++) {
                    if (qeSeq && qeSeq.name === targetSeq.name) {
                        break;
                    }
                    $.sleep(200);
                    if (typeof app.project.openSequence === "function" && targetSeq.sequenceID) {
                        app.project.openSequence(targetSeq.sequenceID);
                    }
                    app.project.activeSequence = targetSeq;
                    app.enableQE();
                    qeSeq = qe.project.getActiveSequence();
                }
            }
            if (!qeSeq) {
                return toJson({ ok: false, error: "QE active sequence is unavailable." });
            }
            if (duplicateFirst && qeSeq.name !== targetSeq.name) {
                return toJson({
                    ok: false,
                    error: "Aborted safely: timeline focus stayed on '" + qeSeq.name + "' instead of '" + targetSeq.name + "'."
                });
            }

            var frameTol = 0.45 / fps;
            var appliedCount = 0;
            var totalSaved = 0.0;
            var savedBeforeIn = 0.0;
            var savedInsideIO = 0.0;

            function isTrackLocked(track) {
                try {
                    return typeof track.isLocked === "function" && track.isLocked();
                } catch (ignoreLock) {
                    return false;
                }
            }

            for (var c = 0; c < merged.length; c++) {
                var cutStart = merged[c].sFrame / fps;
                var cutEnd = merged[c].eFrame / fps;
                var gapSec = cutEnd - cutStart;
                if (gapSec <= 0.01) continue;

                var tcEnd = secondsToTimecode(cutEnd);
                var tcStart = secondsToTimecode(cutStart);

                var vCount = targetSeq.videoTracks.numTracks;
                for (var vt = 0; vt < vCount; vt++) {
                    if (isTrackLocked(targetSeq.videoTracks[vt])) continue;
                    var qeV = qeSeq.getVideoTrackAt(vt);
                    if (qeV) {
                        try { qeV.razor(tcEnd); } catch (e1) {}
                        try { qeV.razor(tcStart); } catch (e2) {}
                    }
                }

                var aCount = targetSeq.audioTracks.numTracks;
                for (var at = 0; at < aCount; at++) {
                    if (isTrackLocked(targetSeq.audioTracks[at])) continue;
                    var qeA = qeSeq.getAudioTrackAt(at);
                    if (qeA) {
                        try { qeA.razor(tcEnd); } catch (e3) {}
                        try { qeA.razor(tcStart); } catch (e4) {}
                    }
                }

                // Remove silent clips without ripple, then shift all following clips together.
                for (var vt2 = 0; vt2 < vCount; vt2++) {
                    var vTrack = targetSeq.videoTracks[vt2];
                    if (isTrackLocked(vTrack)) continue;
                    for (var vc = vTrack.clips.numItems - 1; vc >= 0; vc--) {
                        var vClip = vTrack.clips[vc];
                        if (vClip && vClip.start.seconds >= cutStart - frameTol && vClip.end.seconds <= cutEnd + frameTol) {
                            vClip.remove(false, false);
                        }
                    }
                    for (var vm = 0; vm < vTrack.clips.numItems; vm++) {
                        var vMove = vTrack.clips[vm];
                        if (vMove && vMove.start.seconds >= cutEnd - frameTol) {
                            vMove.move(-gapSec);
                        }
                    }
                }

                for (var at2 = 0; at2 < aCount; at2++) {
                    var aTrack = targetSeq.audioTracks[at2];
                    if (isTrackLocked(aTrack)) continue;
                    for (var ac = aTrack.clips.numItems - 1; ac >= 0; ac--) {
                        var aClip = aTrack.clips[ac];
                        if (aClip && aClip.start.seconds >= cutStart - frameTol && aClip.end.seconds <= cutEnd + frameTol) {
                            aClip.remove(false, false);
                        }
                    }
                    for (var am = 0; am < aTrack.clips.numItems; am++) {
                        var aMove = aTrack.clips[am];
                        if (aMove && aMove.start.seconds >= cutEnd - frameTol) {
                            aMove.move(-gapSec);
                        }
                    }
                }

                if (origIO.hasInOut) {
                    savedBeforeIn += Math.max(0, Math.min(cutEnd, origIO.inSeconds) - cutStart);
                    savedInsideIO += Math.max(0, Math.min(cutEnd, origIO.outSeconds) - Math.max(cutStart, origIO.inSeconds));
                }
                appliedCount++;
                totalSaved += gapSec;
            }

            if (origIO.hasInOut && (savedBeforeIn > 0 || savedInsideIO > 0)) {
                var newIn = Math.max(0, origIO.inSeconds - savedBeforeIn);
                var newOut = Math.max(newIn + 0.05, origIO.outSeconds - savedBeforeIn - savedInsideIO);
                try {
                    if (typeof targetSeq.setInPoint === "function") targetSeq.setInPoint(newIn);
                    if (typeof targetSeq.setOutPoint === "function") targetSeq.setOutPoint(newOut);
                } catch (ignoreUpdateIo) {}
            }

            return toJson({
                ok: true,
                cutCount: appliedCount,
                savedSeconds: Math.round(totalSaved * 100) / 100,
                sequenceName: targetSeq.name
            });
        } catch (e) {
            return toJson({ ok: false, error: e.toString() });
        }
    };
})(OfflineSubtitles);
