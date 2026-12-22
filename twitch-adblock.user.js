// ==UserScript==
// @name         Twitch AdBlock (vaft)
// @version      24.4
// @description  Blocks Twitch ads by intercepting the video worker and substituting an ad-free stream
// @author       pixeltris (updated by Keian-A)
// @match        https://www.twitch.tv/*
// @match        https://twitch.tv/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==
(function() {
    if ( /(^|\.)twitch\.tv$/.test(document.location.hostname) === false ) { return; }
    'use strict';
    const ourTwitchAdSolutionsVersion = 24;// Used to prevent conflicts with outdated versions of the scripts
    if (typeof window.twitchAdSolutionsVersion !== 'undefined' && window.twitchAdSolutionsVersion >= ourTwitchAdSolutionsVersion) {
        console.log("skipping vaft as there's another script active. ourVersion:" + ourTwitchAdSolutionsVersion + " activeVersion:" + window.twitchAdSolutionsVersion);
        window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
        return;
    }
    window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
    function declareOptions(scope) {
        scope.AdSignifier = 'stitched';
        scope.ClientID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
        scope.BackupPlayerTypes = [// In order of preference ('embed' isn't used as it nearly always starts with an ad)
            'site',//Source
            'popout',//Source
            'autoplay',//360p
        ];
        scope.ForceAccessTokenPlayerType = 'popout';
        scope.SkipPlayerReloadOnHevc = false;// If true this will skip player reload on streams which have 2k/4k quality (if you enable this and you use the 2k/4k quality setting you'll get error #4000 / #3000 / spinning wheel on chrome based browsers)
        scope.AlwaysReloadPlayerOnAd = false;// Always pause/play when entering/leaving ads
        scope.ReloadPlayerAfterAd = true;// After the ad finishes do a player reload instead of pause/play
        scope.HasTriggeredPlayerReload = false;
        scope.StreamInfos = [];
        scope.StreamInfosByUrl = [];
        scope.GQLDeviceID = null;
        scope.ClientVersion = null;
        scope.ClientSession = null;
        scope.ClientIntegrityHeader = null;
        scope.AuthorizationHeader = undefined;
        scope.SimulatedAdsDepth = 0;
        scope.PlayerBufferingFix = true;// If true this will pause/play the player when it gets stuck buffering
        scope.PlayerBufferingDelay = 600;// How often should we check the player state (in milliseconds)
        scope.PlayerBufferingSameStateCount = 3;// How many times of seeing the same player state until we trigger pause/play (it will only trigger it one time until the player state changes again)
        scope.PlayerBufferingDangerZone = 1;// The buffering time left (in seconds) when we should ignore the players playback position in the player state check
        scope.PlayerBufferingDoPlayerReload = false;// If true this will do a player reload instead of pause/play (player reloading is better at fixing the playback issues but it takes slightly longer)
        scope.PlayerBufferingMinRepeatDelay = 8000;// Minimum delay (in milliseconds) between each pause/play (this is to avoid over pressing pause/play when there are genuine buffering problems)
        scope.PlayerBufferingPrerollCheckEnabled = false;// Enable this if you're getting an immediate pause/play/reload as you open a stream (which is causing the stream to take longer to load). One problem with this being true is that it can cause the player to get stuck in some instances requiring the user to press pause/play
        scope.PlayerBufferingPrerollCheckOffset = 5;// How far the stream need to move before doing the buffering mitigation (depends on PlayerBufferingPrerollCheckEnabled being true)
        scope.PlayerBufferingEscalateToReload = true;// If true, a stall that pause/play didn't fix (video genuinely not advancing) gets a full player reload on the next attempt. Set to false to only ever use pause/play
        scope.PlayerBufferingEscalateWindow = 30000;// If a pause/play didn't get the player moving again within this window (in milliseconds), the next attempt does a full player reload instead
        scope.BackupTokensSignedOut = true;// Request backup streams as a signed out viewer. With your login they're given the same ad break as the main stream (only the backups are affected, the main stream stays signed in)
        scope.SignedOutDeviceID = null;
        scope.BackupRequestTimeout = 4000;// How long (in milliseconds) a playlist request is held up waiting for a backup stream (anything slower carries on in the background and is used on the next request)
        scope.BackupRequestHardTimeout = 20000;// Hard limit (in milliseconds) after which a backup stream request is abandoned entirely
        scope.BackupSessionHoldTime = 30000;// How long (in milliseconds) to keep a backup stream which has ads, to let its ad finish, before trying a new one
        scope.BackupSessionRetryDelay = 5000;// How long (in milliseconds) to wait before retrying a backup stream which failed to load
        scope.BackupMaxSequenceGap = 10;// Backup streams which are this many segments out of step with the main stream aren't used (the player would freeze)
        scope.BackupMaxTimeBehind = 20000;// Backup streams which are this far behind the main stream (in milliseconds) aren't used
        scope.UseRecordingDuringAds = true;// If every live source has ads then play the recording (VOD) of the stream until they're over. It's a few seconds behind live
        scope.RecordingStartSegments = 1;// How many segments (~10 seconds each) of the recording to start with. More means less chance of buffering but repeating more of the stream
        scope.RecordingRefreshDelay = 3000;// Minimum delay (in milliseconds) between each check for new segments
        scope.RecordingMaxTimeBehind = 45000;// Don't use the recording if it's further behind than this (in milliseconds)
        scope.MinLiveSegmentsAfterAd = 2;// How many live segments must follow an ad for it to be seen as finished
        scope.V2API = false;
        scope.IsAdStrippingEnabled = true;
        scope.AdSegmentCache = new Map();
        scope.AllSegmentsAreAdSegments = false;
    }
    let isActivelyStrippingAds = false;
    let lastStrippingUpdateTime = 0;
    let localStorageHookFailed = false;
    const twitchWorkers = [];
    const workerStringConflicts = [
        'twitch',
        'isVariantA'// TwitchNoSub
    ];
    const workerStringAllow = [];
    const workerStringReinsert = [
        'isVariantA',// TwitchNoSub (prior to (0.9))
        'besuper/',// TwitchNoSub (0.9)
        '${patch_url}'// TwitchNoSub (0.9.1)
    ];
    function getCleanWorker(worker) {
        let root = null;
        let parent = null;
        let proto = worker;
        while (proto) {
            const workerString = proto.toString();
            if (workerStringConflicts.some((x) => workerString.includes(x)) && !workerStringAllow.some((x) => workerString.includes(x))) {
                if (parent !== null) {
                    Object.setPrototypeOf(parent, Object.getPrototypeOf(proto));
                }
            } else {
                if (root === null) {
                    root = proto;
                }
                parent = proto;
            }
            proto = Object.getPrototypeOf(proto);
        }
        return root;
    }
    function getWorkersForReinsert(worker) {
        const result = [];
        let proto = worker;
        while (proto) {
            const workerString = proto.toString();
            if (workerStringReinsert.some((x) => workerString.includes(x))) {
                result.push(proto);
            } else {
            }
            proto = Object.getPrototypeOf(proto);
        }
        return result;
    }
    function reinsertWorkers(worker, reinsert) {
        let parent = worker;
        for (let i = 0; i < reinsert.length; i++) {
            Object.setPrototypeOf(reinsert[i], parent);
            parent = reinsert[i];
        }
        return parent;
    }
    function isValidWorker(worker) {
        const workerString = worker.toString();
        return !workerStringConflicts.some((x) => workerString.includes(x))
            || workerStringAllow.some((x) => workerString.includes(x))
            || workerStringReinsert.some((x) => workerString.includes(x));
    }
    function hookWindowWorker() {
        const reinsert = getWorkersForReinsert(window.Worker);
        const newWorker = class Worker extends getCleanWorker(window.Worker) {
            constructor(twitchBlobUrl, options) {
                let isTwitchWorker = false;
                try {
                    isTwitchWorker = new URL(twitchBlobUrl).origin.endsWith('.twitch.tv');
                } catch {}
                if (!isTwitchWorker) {
                    super(twitchBlobUrl, options);
                    return;
                }
                const newBlobStr = `
                    const pendingFetchRequests = new Map();
                    ${stripAdSegments.toString()}
                    ${fetchTextWithTimeout.toString()}
                    ${getPlaylistInfo.toString()}
                    ${canSwitchToBackup.toString()}
                    ${getBackupSession.toString()}
                    ${checkBackupStream.toString()}
                    ${findBackupStream.toString()}
                    ${getRecording.toString()}
                    ${getRecordingStream.toString()}
                    ${getRecordingSegments.toString()}
                    ${getStreamUrlForResolution.toString()}
                    ${processM3U8.toString()}
                    ${hookWorkerFetch.toString()}
                    ${declareOptions.toString()}
                    ${getAccessToken.toString()}
                    ${gqlRequest.toString()}
                    ${parseAttributes.toString()}
                    ${getWasmWorkerJs.toString()}
                    ${getServerTimeFromM3u8.toString()}
                    ${replaceServerTimeInM3u8.toString()}
                    const workerString = getWasmWorkerJs('${twitchBlobUrl.replaceAll("'", "%27")}');
                    declareOptions(self);
                    GQLDeviceID = ${GQLDeviceID ? "'" + GQLDeviceID + "'" : null};
                    AuthorizationHeader = ${AuthorizationHeader ? "'" + AuthorizationHeader + "'" : undefined};
                    ClientIntegrityHeader = ${ClientIntegrityHeader ? "'" + ClientIntegrityHeader + "'" : null};
                    ClientVersion = ${ClientVersion ? "'" + ClientVersion + "'" : null};
                    ClientSession = ${ClientSession ? "'" + ClientSession + "'" : null};
                    self.addEventListener('message', function(e) {
                        if (e.data.key == 'UpdateClientVersion') {
                            ClientVersion = e.data.value;
                        } else if (e.data.key == 'UpdateClientSession') {
                            ClientSession = e.data.value;
                        } else if (e.data.key == 'UpdateClientId') {
                            ClientID = e.data.value;
                        } else if (e.data.key == 'UpdateDeviceId') {
                            GQLDeviceID = e.data.value;
                        } else if (e.data.key == 'UpdateClientIntegrityHeader') {
                            ClientIntegrityHeader = e.data.value;
                        } else if (e.data.key == 'UpdateAuthorizationHeader') {
                            AuthorizationHeader = e.data.value;
                        } else if (e.data.key == 'FetchResponse') {
                            const responseData = e.data.value;
                            if (pendingFetchRequests.has(responseData.id)) {
                                const { resolve, reject } = pendingFetchRequests.get(responseData.id);
                                pendingFetchRequests.delete(responseData.id);
                                if (responseData.error) {
                                    reject(new Error(responseData.error));
                                } else {
                                    // Create a Response object from the response data
                                    const response = new Response(responseData.body, {
                                        status: responseData.status,
                                        statusText: responseData.statusText,
                                        headers: responseData.headers
                                    });
                                    resolve(response);
                                }
                            }
                        } else if (e.data.key == 'TriggeredPlayerReload') {
                            HasTriggeredPlayerReload = true;
                        } else if (e.data.key == 'SimulateAds') {
                            SimulatedAdsDepth = e.data.value;
                            console.log('SimulatedAdsDepth: ' + SimulatedAdsDepth);
                        } else if (e.data.key == 'AllSegmentsAreAdSegments') {
                            AllSegmentsAreAdSegments = !AllSegmentsAreAdSegments;
                            console.log('AllSegmentsAreAdSegments: ' + AllSegmentsAreAdSegments);
                        }
                    });
                    hookWorkerFetch();
                    eval(workerString);
                `;
                super(URL.createObjectURL(new Blob([newBlobStr])), options);
                twitchWorkers.push(this);
                this.addEventListener('message', (e) => {
                    if (e.data.key == 'UpdateAdBlockBanner') {
                        updateAdblockBanner(e.data);
                    } else if (e.data.key == 'PauseResumePlayer') {
                        doTwitchPlayerTask(true, false);
                    } else if (e.data.key == 'ReloadPlayer') {
                        doTwitchPlayerTask(false, true);
                    }
                });
                this.addEventListener('message', async event => {
                    if (event.data.key == 'FetchRequest') {
                        const fetchRequest = event.data.value;
                        const responseData = await handleWorkerFetchRequest(fetchRequest);
                        this.postMessage({
                            key: 'FetchResponse',
                            value: responseData
                        });
                    }
                });
            }
        };
        let workerInstance = reinsertWorkers(newWorker, reinsert);
        Object.defineProperty(window, 'Worker', {
            get: function() {
                return workerInstance;
            },
            set: function(value) {
                if (isValidWorker(value)) {
                    workerInstance = value;
                } else {
                    console.log('Attempt to set twitch worker denied');
                }
            }
        });
    }
    function getWasmWorkerJs(twitchBlobUrl) {
        const req = new XMLHttpRequest();
        req.open('GET', twitchBlobUrl, false);
        req.overrideMimeType("text/javascript");
        req.send();
        return req.responseText;
    }
    function hookWorkerFetch() {
        console.log('hookWorkerFetch (vaft)');
        const realFetch = fetch;
        fetch = async function(url, options) {
            if (typeof url === 'string') {
                if (AdSegmentCache.has(url)) {
                    return new Promise(function(resolve, reject) {
                        const send = function() {
                            return realFetch('data:video/mp4;base64,AAAAKGZ0eXBtcDQyAAAAAWlzb21tcDQyZGFzaGF2YzFpc282aGxzZgAABEltb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAYagAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAABqHRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAURtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAADvbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAACzc3RibAAAAGdzdHNkAAAAAAAAAAEAAABXbXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAAzZXNkcwAAAAADgICAIgABAASAgIAUQBUAAAAAAAAAAAAAAAWAgIACEZAGgICAAQIAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAeV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAFoAAAAAAGBbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAA9CQAAAAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABLG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOxzdGJsAAAAoHN0c2QAAAAAAAAAAQAAAJBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoABaABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAOmF2Y0MBTUAe/+EAI2dNQB6WUoFAX/LgLUBAQFAAAD6AAA6mDgAAHoQAA9CW7y4KAQAEaOuPIAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAC4AAAAAAoAAAAAAACB0cmV4AAAAAAAAAAIAAAABAACCNQAAAAACQAAA', options).then(function(response) {
                                resolve(response);
                            })['catch'](function(err) {
                                reject(err);
                            });
                        };
                        send();
                    });
                }
                url = url.trimEnd();
                if (url.endsWith('m3u8')) {
                    // NOTE: Previously any exception thrown while processing the playlist left this promise unresolved forever,
                    // which made the player wait indefinitely on the playlist (a frozen stream). Always hand back a playlist.
                    const response = await realFetch(url, options);
                    if (response.status !== 200) {
                        return response;
                    }
                    const originalText = await response.text();
                    try {
                        return new Response(await processM3U8(url, originalText, realFetch));
                    } catch (err) {
                        console.error('processM3U8 failed, using original playlist: ' + err);
                        return new Response(originalText);
                    }
                } else if (url.includes('/channel/hls/') && !url.includes('picture-by-picture')) {
                    V2API = url.includes('/api/v2/');
                    const channelName = (new URL(url)).pathname.match(/([^\/]+)(?=\.\w+$)/)[0];
                    if (ForceAccessTokenPlayerType) {
                        // parent_domains is used to determine if the player is embeded and stripping it gets rid of fake ads
                        const tempUrl = new URL(url);
                        tempUrl.searchParams.delete('parent_domains');
                        url = tempUrl.toString();
                    }
                    const response = await realFetch(url, options);
                    if (response.status != 200) {
                        return response;
                    }
                    const encodingsM3u8 = await response.text();
                    try {
                        const serverTime = getServerTimeFromM3u8(encodingsM3u8);
                        let streamInfo = StreamInfos[channelName];
                        if (streamInfo != null && streamInfo.EncodingsM3U8 != null) {
                            // Check if the cached encodings are dead (the stream probably restarted). This request previously had
                            // no timeout/error handling, so a slow or failed check could freeze the player after an ad reload.
                            let isCachedEncodingsAlive = false;
                            const cachedStreamUrl = streamInfo.EncodingsM3U8.match(/^https:.*\.m3u8$/m)?.[0];
                            if (cachedStreamUrl) {
                                try {
                                    isCachedEncodingsAlive = (await fetchTextWithTimeout(realFetch, cachedStreamUrl, BackupRequestTimeout)).status === 200;
                                } catch {}
                            }
                            if (!isCachedEncodingsAlive) {
                                streamInfo = null;
                            }
                        }
                        if (streamInfo == null || streamInfo.EncodingsM3U8 == null) {
                            StreamInfos[channelName] = streamInfo = {
                                ChannelName: channelName,
                                IsShowingAd: false,
                                LastPlayerReload: 0,
                                EncodingsM3U8: encodingsM3u8,
                                ModifiedM3U8: null,
                                IsUsingModifiedM3U8: false,
                                UsherParams: (new URL(url)).search,
                                RequestedAds: new Set(),
                                Urls: [],// xxx.m3u8 -> { Resolution: "284x160", FrameRate: 30.0 }
                                ResolutionList: [],
                                BackupSessions: Object.create(null),// player type -> { OpenedAt, EncodingsM3U8, Ready }
                                BackupStatus: Object.create(null),// player type -> why it is / isn't being used (for logging)
                                SignedInBackupPlayerTypes: new Set(),// Player types which were refused without a login
                                HoldingMainReason: null,
                                HasReloadedForBackup: false,
                                Recording: null,
                                ServedEndSequence: null,// The last segment number given to the player (including ads and prefetched segments)
                                PlayerEndSequence: null,// The last segment number given to the player which it could show (null when it has just loaded)
                                ActiveBackupPlayerType: null,
                                IsMidroll: false,
                                IsStrippingAdSegments: false,
                                NumStrippedAdSegments: 0
                            };
                            const lines = encodingsM3u8.replaceAll('\r', '').split('\n');
                            for (let i = 0; i < lines.length - 1; i++) {
                                if (lines[i].startsWith('#EXT-X-STREAM-INF') && lines[i + 1].includes('.m3u8')) {
                                    const attributes = parseAttributes(lines[i]);
                                    const resolution = attributes['RESOLUTION'];
                                    if (resolution) {
                                        const resolutionInfo = {
                                            Resolution: resolution,
                                            FrameRate: attributes['FRAME-RATE'],
                                            Codecs: attributes['CODECS'],
                                            Url: lines[i + 1]
                                        };
                                        streamInfo.Urls[lines[i + 1]] = resolutionInfo;
                                        streamInfo.ResolutionList.push(resolutionInfo);
                                    }
                                    StreamInfosByUrl[lines[i + 1]] = streamInfo;
                                }
                            }
                            const nonHevcResolutionList = streamInfo.ResolutionList.filter((element) => String(element.Codecs ?? '').startsWith('avc') || String(element.Codecs ?? '').startsWith('av0'));
                            if (AlwaysReloadPlayerOnAd || (nonHevcResolutionList.length > 0 && streamInfo.ResolutionList.some((element) => String(element.Codecs ?? '').startsWith('hev') || String(element.Codecs ?? '').startsWith('hvc')) && !SkipPlayerReloadOnHevc)) {
                                if (nonHevcResolutionList.length > 0) {
                                    for (let i = 0; i < lines.length - 1; i++) {
                                        if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
                                            const resSettings = parseAttributes(lines[i].substring(lines[i].indexOf(':') + 1));
                                            const codecsKey = 'CODECS';
                                            const codecs = String(resSettings[codecsKey] ?? '');
                                            if (codecs.startsWith('hev') || codecs.startsWith('hvc')) {
                                                const oldResolution = resSettings['RESOLUTION'];
                                                const [targetWidth, targetHeight] = oldResolution.split('x').map(Number);
                                                const newResolutionInfo = nonHevcResolutionList.sort((a, b) => {
                                                    // TODO: Take into account 'Frame-Rate' when sorting (i.e. 1080p60 vs 1080p30)
                                                    const [streamWidthA, streamHeightA] = a.Resolution.split('x').map(Number);
                                                    const [streamWidthB, streamHeightB] = b.Resolution.split('x').map(Number);
                                                    return Math.abs((streamWidthA * streamHeightA) - (targetWidth * targetHeight)) - Math.abs((streamWidthB * streamHeightB) - (targetWidth * targetHeight));
                                                })[0];
                                                console.log('ModifiedM3U8 swap ' + resSettings[codecsKey] + ' to ' + newResolutionInfo.Codecs + ' oldRes:' + oldResolution + ' newRes:' + newResolutionInfo.Resolution);
                                                lines[i] = lines[i].replace(/CODECS="[^"]+"/, `CODECS="${newResolutionInfo.Codecs}"`);
                                                lines[i + 1] = newResolutionInfo.Url + ' '.repeat(i + 1);// The stream doesn't load unless each url line is unique
                                            }
                                        }
                                    }
                                }
                                if (nonHevcResolutionList.length > 0 || AlwaysReloadPlayerOnAd) {
                                    streamInfo.ModifiedM3U8 = lines.join('\n');
                                }
                            }
                        }
                        streamInfo.LastPlayerReload = Date.now();
                        streamInfo.PlayerEndSequence = null;
                        streamInfo.ServedEndSequence = null;
                        streamInfo.Recording = null;
                        return new Response(replaceServerTimeInM3u8(streamInfo.IsUsingModifiedM3U8 ? streamInfo.ModifiedM3U8 : streamInfo.EncodingsM3U8, serverTime));
                    } catch (err) {
                        console.error('Failed to process encodings m3u8, using original: ' + err);
                        return new Response(encodingsM3u8);
                    }
                }
            }
            return realFetch.apply(this, arguments);
        };
    }
    function getServerTimeFromM3u8(encodingsM3u8) {
        if (V2API) {
            const matches = encodingsM3u8.match(/#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="([^"]+)"/);
            return matches && matches.length > 1 ? matches[1] : null;
        }
        const matches = encodingsM3u8.match('SERVER-TIME="([0-9.]+)"');
        return matches && matches.length > 1 ? matches[1] : null;
    }
    async function fetchTextWithTimeout(realFetch, url, timeoutMs) {
        // Fetch with a hard timeout (covering both headers and body) so a stalled request can't block playlist delivery
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await realFetch(url, { signal: controller.signal });
            const text = response.status === 200 ? await response.text() : null;
            return { status: response.status, text: text };
        } finally {
            clearTimeout(timer);
        }
    }
    function replaceServerTimeInM3u8(encodingsM3u8, newServerTime) {
        if (V2API) {
            return newServerTime ? encodingsM3u8.replace(/(#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE=")[^"]+(")/, `$1${newServerTime}$2`) : encodingsM3u8;
        }
        return newServerTime ? encodingsM3u8.replace(new RegExp('(SERVER-TIME=")[0-9.]+"'), `SERVER-TIME="${newServerTime}"`) : encodingsM3u8;
    }
    function stripAdSegments(textStr, stripAllSegments, streamInfo) {
        let hasStrippedAdSegments = false;
        const lines = textStr.replaceAll('\r', '').split('\n');
        const newAdUrl = 'https://twitch.tv';
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            // Remove tracking urls which appear in the overlay UI
            line = line
                .replaceAll(/(X-TV-TWITCH-AD-URL=")(?:[^"]*)(")/g, `$1${newAdUrl}$2`)
                .replaceAll(/(X-TV-TWITCH-AD-CLICK-TRACKING-URL=")(?:[^"]*)(")/g, `$1${newAdUrl}$2`);
            if (i < lines.length - 1 && line.startsWith('#EXTINF') && (!line.includes(',live') || stripAllSegments || AllSegmentsAreAdSegments)) {
                const segmentUrl = lines[i + 1];
                if (!AdSegmentCache.has(segmentUrl)) {
                    streamInfo.NumStrippedAdSegments++;
                }
                AdSegmentCache.set(segmentUrl, Date.now());
                hasStrippedAdSegments = true;
            }
            if (line.includes(AdSignifier)) {
                hasStrippedAdSegments = true;
            }
        }
        if (hasStrippedAdSegments) {
            for (let i = 0; i < lines.length; i++) {
                // No low latency during ads (otherwise it's possible for the player to prefetch and display ad segments)
                if (lines[i].startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                    lines[i] = '';
                }
            }
        } else {
            streamInfo.NumStrippedAdSegments = 0;
        }
        // Only report this while there's nothing to watch. Twitch leaves finished ads in the playlist for ~30 seconds and the buffering fix (which is
        // off while stripping) is needed as soon as the live segments return
        streamInfo.IsStrippingAdSegments = hasStrippedAdSegments && (!!stripAllSegments || AllSegmentsAreAdSegments || getPlaylistInfo(textStr).HasAds);
        AdSegmentCache.forEach((value, key, map) => {
            if (value < Date.now() - 120000) {
                map.delete(key);
            }
        });
        return lines.join('\n');
    }
    function getStreamUrlForResolution(encodingsM3u8, resolutionInfo) {
        const encodingsLines = encodingsM3u8.replaceAll('\r', '').split('\n');
        const [targetWidth, targetHeight] = resolutionInfo.Resolution.split('x').map(Number);
        let matchedResolutionUrl = null;
        let matchedFrameRate = false;
        let closestResolutionUrl = null;
        let closestResolutionDifference = Infinity;
        for (let i = 0; i < encodingsLines.length - 1; i++) {
            if (encodingsLines[i].startsWith('#EXT-X-STREAM-INF') && encodingsLines[i + 1].includes('.m3u8')) {
                const attributes = parseAttributes(encodingsLines[i]);
                const resolution = attributes['RESOLUTION'];
                const frameRate = attributes['FRAME-RATE'];
                if (resolution) {
                    if (resolution == resolutionInfo.Resolution && (!matchedResolutionUrl || (!matchedFrameRate && frameRate == resolutionInfo.FrameRate))) {
                        matchedResolutionUrl = encodingsLines[i + 1];
                        matchedFrameRate = frameRate == resolutionInfo.FrameRate;
                        if (matchedFrameRate) {
                            return matchedResolutionUrl;
                        }
                    }
                    const [width, height] = resolution.split('x').map(Number);
                    const difference = Math.abs((width * height) - (targetWidth * targetHeight));
                    if (difference < closestResolutionDifference) {
                        closestResolutionUrl = encodingsLines[i + 1];
                        closestResolutionDifference = difference;
                    }
                }
            }
        }
        return closestResolutionUrl;
    }
    function getPlaylistInfo(m3u8Text) {
        const lines = m3u8Text.replaceAll('\r', '').split('\n');
        let numSegments = 0;
        let numLiveAtEnd = 0;// Live segments after the last ad segment
        let endTime = null;
        for (let i = 0; i < lines.length; i++) {
            if (lines[i].startsWith('#EXTINF')) {
                numSegments++;
                numLiveAtEnd = lines[i].includes(',live') ? numLiveAtEnd + 1 : 0;
            } else if (lines[i].startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
                endTime = Date.parse(lines[i].substring(lines[i].indexOf(':') + 1)) || endTime;
            }
        }
        const sequence = Number(m3u8Text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1] ?? NaN);
        return {
            // Twitch keeps a finished ad (and its tags) in the playlist for ~30 seconds. It's over once there are live segments after it
            HasAds: m3u8Text.includes(AdSignifier) && numLiveAtEnd < MinLiveSegmentsAfterAd,
            IsAdUpcoming: m3u8Text.includes(AdSignifier) && numLiveAtEnd === numSegments,// Ads are announced a few seconds before they start
            NumPrefetch: lines.filter((line) => line.startsWith('#EXT-X-TWITCH-PREFETCH:')).length,
            EndSequence: sequence + numSegments,
            EndTime: endTime
        };
    }
    function canSwitchToBackup(streamInfo, mainInfo, backupInfo) {
        // The player tracks segments by number. A session which was opened on an ad is numbered from 0, and serving that (or anything else which
        // doesn't line up with what the player already has) leaves it waiting on a frozen frame for segment numbers which never come
        const playerSequence = streamInfo.PlayerEndSequence;
        if (playerSequence === null) {
            return true;// The player has only just (re)loaded, so there's nothing to line up with
        }
        if (backupInfo.EndSequence < Math.min(playerSequence, mainInfo.EndSequence) - BackupMaxSequenceGap ||
            backupInfo.EndSequence > Math.max(playerSequence, mainInfo.EndSequence) + BackupMaxSequenceGap) {
            return false;
        }
        return mainInfo.EndTime === null || backupInfo.EndTime === null || mainInfo.EndTime - backupInfo.EndTime <= BackupMaxTimeBehind;
    }
    function getBackupSession(streamInfo, playerType, realFetch) {
        // Ads are stitched in per playback session, so sessions are kept (rather than requesting a new one whenever there's an ad). A new session
        // can start with its own ad, so replacing them on every playlist request means never getting to the end of an ad
        const existingSession = streamInfo.BackupSessions[playerType];
        if (existingSession) {
            return existingSession;
        }
        const session = streamInfo.BackupSessions[playerType] = { OpenedAt: Date.now(), EncodingsM3U8: null, Ready: null };
        session.Ready = (async () => {
            const signedOut = BackupTokensSignedOut && !streamInfo.SignedInBackupPlayerTypes.has(playerType);
            try {
                const accessTokenResponse = await getAccessToken(streamInfo.ChannelName, playerType, signedOut);
                const accessToken = accessTokenResponse.status === 200 ? (await accessTokenResponse.json())?.data?.streamPlaybackAccessToken : null;
                let isRefused = accessTokenResponse.status === 200 && !accessToken;
                if (accessToken) {
                    const urlInfo = new URL('https://usher.ttvnw.net/api/' + (V2API ? 'v2/' : '') + 'channel/hls/' + streamInfo.ChannelName + '.m3u8' + streamInfo.UsherParams);
                    urlInfo.searchParams.set('sig', accessToken.signature);
                    urlInfo.searchParams.set('token', accessToken.value);
                    if (urlInfo.searchParams.has('play_session_id')) {
                        // Reusing the id of the page would tie the backup to the ad break of the main stream
                        urlInfo.searchParams.set('play_session_id', Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join(''));
                    }
                    const encodingsM3u8Response = await fetchTextWithTimeout(realFetch, urlInfo.href, BackupRequestHardTimeout);
                    session.EncodingsM3U8 = encodingsM3u8Response.text;
                    isRefused = encodingsM3u8Response.status === 401 || encodingsM3u8Response.status === 403;
                }
                if (isRefused && signedOut) {
                    // Some streams need a login (i.e. age restricted / subscriber only)
                    streamInfo.SignedInBackupPlayerTypes.add(playerType);
                }
            } catch (err) {}
            return session;
        })();
        return session;
    }
    async function checkBackupStream(streamInfo, playerType, currentResolution, mainInfo, realFetch) {
        const session = getBackupSession(streamInfo, playerType, realFetch);
        await session.Ready;
        const closeSession = (minAge) => {
            if (streamInfo.BackupSessions[playerType] === session && Date.now() - session.OpenedAt >= minAge) {
                streamInfo.BackupSessions[playerType] = null;
            }
        };
        const streamM3u8Url = session.EncodingsM3U8 ? getStreamUrlForResolution(session.EncodingsM3U8, currentResolution) : null;
        if (!streamM3u8Url) {
            streamInfo.BackupStatus[playerType] = 'unavailable';
            closeSession(BackupSessionRetryDelay);
            return null;
        }
        try {
            const response = await fetchTextWithTimeout(realFetch, streamM3u8Url, BackupRequestTimeout);
            if (response.status !== 200 || !response.text) {
                streamInfo.BackupStatus[playerType] = 'http ' + response.status;
                closeSession(BackupSessionRetryDelay);
                return null;
            }
            const info = getPlaylistInfo(response.text);
            const isSimulatedAd = SimulatedAdsDepth > 0 && BackupPlayerTypes.indexOf(playerType) < SimulatedAdsDepth - 1;
            if (info.HasAds || isSimulatedAd) {
                streamInfo.BackupStatus[playerType] = 'has ads';
            } else if (streamInfo.ActiveBackupPlayerType !== playerType && !canSwitchToBackup(streamInfo, mainInfo, info)) {
                streamInfo.BackupStatus[playerType] = 'out of sync';
            } else {
                streamInfo.BackupStatus[playerType] = 'ok';
                return { PlayerType: playerType, Text: response.text };
            }
            closeSession(BackupSessionHoldTime);
        } catch (err) {
            streamInfo.BackupStatus[playerType] = 'timed out';
        }
        return null;
    }
    function getRecording(streamInfo, realFetch) {
        // Finds the recording (VOD) which Twitch makes while the channel is live
        if (streamInfo.Recording) {
            return streamInfo.Recording;
        }
        const recording = streamInfo.Recording = { EncodingsM3U8: null, Status: 'loading', Ready: null, Url: null, BaseTime: null, Segments: [], FetchedAt: 0, StartSequence: null, StartIndex: null };
        recording.Ready = (async () => {
            try {
                const infoResponse = await gqlRequest({
                    query: 'query($login: String!) { user(login: $login) { stream { archiveVideo { id } } } }',
                    variables: { login: streamInfo.ChannelName }
                }, true);
                const videoID = (await infoResponse.json())?.data?.user?.stream?.archiveVideo?.id;
                if (!videoID) {
                    recording.Status = 'none';
                    return;
                }
                const accessTokenResponse = await getAccessToken('', 'site', true, videoID);
                const accessToken = (await accessTokenResponse.json())?.data?.videoPlaybackAccessToken;
                if (!accessToken) {
                    recording.Status = 'refused';
                    return;
                }
                const urlInfo = new URL('https://usher.ttvnw.net/vod/' + videoID + '.m3u8');
                urlInfo.searchParams.set('allow_source', 'true');
                urlInfo.searchParams.set('player_backend', 'mediaplayer');
                urlInfo.searchParams.set('playlist_include_framerate', 'true');
                urlInfo.searchParams.set('supported_codecs', 'h264');
                urlInfo.searchParams.set('sig', accessToken.signature);
                urlInfo.searchParams.set('token', accessToken.value);
                const response = await fetchTextWithTimeout(realFetch, urlInfo.href, BackupRequestHardTimeout);
                recording.EncodingsM3U8 = response.text;
                recording.Status = response.text ? 'ok' : 'refused';// i.e. subscriber only
            } catch (err) {
                recording.Status = 'failed';
            }
        })();
        return recording;
    }
    async function getRecordingStream(streamInfo, currentResolution, mainInfo, realFetch) {
        // Every live source can have the same ad at the same time (the streamer runs them for everyone), but the recording never has any and it's only a few
        // seconds behind. This makes a live playlist out of it which carries on from the last segment that was given to the player
        const recording = getRecording(streamInfo, realFetch);
        await recording.Ready;
        if (!recording.EncodingsM3U8) {
            return null;
        }
        const recordingUrl = getStreamUrlForResolution(recording.EncodingsM3U8, currentResolution);
        if (recordingUrl !== recording.Url || Date.now() - recording.FetchedAt >= RecordingRefreshDelay) {
            // The segments are the same for every quality, so it's fine to change between them
            recording.Url = recordingUrl;
            try {
                const response = await fetchTextWithTimeout(realFetch, recording.Url, BackupRequestTimeout);
                if (response.text) {
                    recording.FetchedAt = Date.now();
                    recording.Segments = getRecordingSegments(response.text, recording);
                }
            } catch (err) {}
        }
        const lastSegment = recording.Segments[recording.Segments.length - 1];
        if (!lastSegment || Date.now() - (lastSegment.StartTime + lastSegment.Duration * 1000) > RecordingMaxTimeBehind) {
            recording.Status = lastSegment ? 'too far behind' : 'empty';
            return null;
        }
        recording.Status = 'ok';
        if (recording.StartIndex === null || streamInfo.ActiveBackupPlayerType !== 'recording') {
            // Keep moving the start forwards until it's actually being played
            // A player which has only just loaded wants a few segments to start from, otherwise repeat as little as possible
            const numSegments = streamInfo.ServedEndSequence === null ? 3 : RecordingStartSegments;
            recording.StartIndex = recording.Segments[Math.max(0, recording.Segments.length - numSegments)].Index;
            recording.StartSequence = streamInfo.ServedEndSequence ?? mainInfo.EndSequence;
        }
        const segments = recording.Segments.filter((segment) => segment.Index >= recording.StartIndex);
        const lines = [
            '#EXTM3U',
            '#EXT-X-VERSION:6',
            '#EXT-X-TARGETDURATION:' + Math.ceil(Math.max(...segments.map((segment) => segment.Duration))),
            '#EXT-X-MEDIA-SEQUENCE:' + recording.StartSequence,
            '#EXT-X-DISCONTINUITY'
        ];
        let map = null;
        for (let i = 0; i < segments.length; i++) {
            if (i > 0 && segments[i].IsDiscontinuity) {
                lines.push('#EXT-X-DISCONTINUITY');
            }
            if (segments[i].Map !== map) {
                map = segments[i].Map;
                lines.push('#EXT-X-MAP:URI="' + map + '"');
            }
            lines.push('#EXT-X-PROGRAM-DATE-TIME:' + new Date(segments[i].StartTime).toISOString());
            lines.push('#EXTINF:' + segments[i].Duration.toFixed(3) + ',live');
            lines.push(segments[i].Url);
        }
        return { PlayerType: 'recording', Text: lines.join('\n') + '\n' };
    }
    function getRecordingSegments(m3u8Text, recording) {
        const segments = [];
        const lines = m3u8Text.replaceAll('\r', '').split('\n');
        let map = null;
        let time = null;
        let duration = 0;
        let totalDuration = 0;
        let isDiscontinuity = false;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.startsWith('#EXT-X-MAP:')) {
                map = new URL(line.match(/URI="([^"]+)"/)[1], recording.Url).href;
            } else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
                time = Date.parse(line.substring(line.indexOf(':') + 1));
            } else if (line.startsWith('#EXT-X-DISCONTINUITY')) {
                isDiscontinuity = true;
            } else if (line.startsWith('#EXTINF:')) {
                duration = parseFloat(line.substring(8));
            } else if (line && !line.startsWith('#')) {
                segments.push({ Index: segments.length, Url: line, Map: map, IsDiscontinuity: isDiscontinuity, StartTime: time, Offset: totalDuration, Duration: duration });
                totalDuration += duration;
                time = time === null ? null : time + duration * 1000;
                isDiscontinuity = false;
            }
        }
        if (segments.length > 0 && time === null) {
            // Not all recordings have the time of each segment, but there's always the time that the playlist was written
            const writtenAt = Date.parse(m3u8Text.match(/#ID3-EQUIV-TDTG:(\S+)/)?.[1] + 'Z') || Date.now();
            recording.BaseTime = recording.BaseTime ?? writtenAt - totalDuration * 1000;// Only set once so that the times don't shift about between requests
        }
        return segments.slice(-60).map((segment) => ({
            ...segment,
            Url: new URL(segment.Url, recording.Url).href,
            StartTime: segment.StartTime ?? recording.BaseTime + segment.Offset * 1000
        }));
    }
    async function findBackupStream(streamInfo, currentResolution, mainInfo, realFetch) {
        const activePlayerType = streamInfo.ActiveBackupPlayerType;
        if (!mainInfo.HasAds && !activePlayerType && SimulatedAdsDepth == 0) {
            if (mainInfo.IsAdUpcoming && UseRecordingDuringAds) {
                getRecording(streamInfo, realFetch);// Get this ready before the ad starts
            }
            return null;// The ad on the main stream is already over, there's nothing left to cover up
        }
        // Limits how long the playlist request is held up. Anything slower carries on in the background and is ready for the next request (~2 seconds later)
        const deadline = new Promise((resolve) => setTimeout(() => resolve(null), BackupRequestTimeout));
        const check = (playerType) => checkBackupStream(streamInfo, playerType, currentResolution, mainInfo, realFetch);
        const checkRecording = () => UseRecordingDuringAds && SimulatedAdsDepth <= BackupPlayerTypes.length + 1 ? getRecordingStream(streamInfo, currentResolution, mainInfo, realFetch) : null;
        const recordingCheck = checkRecording();// Get this ready in the meantime
        if (activePlayerType === 'recording') {
            const recording = await Promise.race([recordingCheck, deadline]);
            if (recording) {
                return recording;
            }
        } else if (activePlayerType) {
            // Stay on the backup which is already playing for as long as it's fine
            const backup = await Promise.race([check(activePlayerType), deadline]);
            if (backup) {
                return backup;
            }
        }
        // Check the rest all at once, but take them in order of preference
        const checks = BackupPlayerTypes.filter((playerType) => playerType !== activePlayerType).map(check);
        for (let i = 0; i < checks.length; i++) {
            const backup = await Promise.race([checks[i], deadline]);
            if (backup) {
                return backup;
            }
        }
        const recording = await Promise.race([recordingCheck, deadline]);
        if (recording) {
            return recording;
        }
        if (mainInfo.HasAds && !streamInfo.HasReloadedForBackup && BackupPlayerTypes.some((playerType) => streamInfo.BackupStatus[playerType] === 'out of sync')) {
            // There's an ad-free backup but its numbering doesn't fit what the player has. Reload the player (once per ad break) so that it can be used,
            // otherwise the stream would be frozen until the ads are over
            streamInfo.HasReloadedForBackup = true;
            console.log('Reloading the player to switch to an ad-free backup');
            postMessage({
                key: 'ReloadPlayer'
            });
        }
        return null;
    }
    async function processM3U8(url, textStr, realFetch) {
        const streamInfo = StreamInfosByUrl[url];
        if (!streamInfo) {
            return textStr;
        }
        if (HasTriggeredPlayerReload) {
            HasTriggeredPlayerReload = false;
            streamInfo.LastPlayerReload = Date.now();
        }
        const haveAdTags = textStr.includes(AdSignifier) || SimulatedAdsDepth > 0;
        if (haveAdTags) {
            streamInfo.IsMidroll = textStr.includes('"MIDROLL"') || textStr.includes('"midroll"');
            if (!streamInfo.IsShowingAd) {
                streamInfo.IsShowingAd = true;
                postMessage({
                    key: 'UpdateAdBlockBanner',
                    isMidroll: streamInfo.IsMidroll,
                    hasAds: streamInfo.IsShowingAd,
                    isStrippingAdSegments: false
                });
            }
            if (!streamInfo.IsMidroll) {
                const lines = textStr.replaceAll('\r', '').split('\n');
                for (let i = 0; i < lines.length; i++) {
                    const line = lines[i];
                    if (line.startsWith('#EXTINF') && lines.length > i + 1) {
                        if (!line.includes(',live') && !streamInfo.RequestedAds.has(lines[i + 1])) {
                            // Only request one .ts file per .m3u8 request to avoid making too many requests
                            //console.log('Fetch ad .ts file');
                            streamInfo.RequestedAds.add(lines[i + 1]);
                            fetch(lines[i + 1]).then((response) => response.blob()).catch(() => {});
                            break;
                        }
                    }
                }
            }
            const currentResolution = streamInfo.Urls[url];
            if (!currentResolution) {
                console.log('Ads will leak due to missing resolution info for ' + url);
                return textStr;
            }
            const currentCodecs = String(currentResolution.Codecs ?? '');
            const isHevc = currentCodecs.startsWith('hev') || currentCodecs.startsWith('hvc');
            if (((isHevc && !SkipPlayerReloadOnHevc) || AlwaysReloadPlayerOnAd) && streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8) {
                streamInfo.IsUsingModifiedM3U8 = true;
                streamInfo.LastPlayerReload = Date.now();
                postMessage({
                    key: 'ReloadPlayer'
                });
            }
            const mainInfo = getPlaylistInfo(textStr);
            const backup = await findBackupStream(streamInfo, currentResolution, mainInfo, realFetch);
            if (backup) {
                textStr = backup.Text;
                if (streamInfo.ActiveBackupPlayerType != backup.PlayerType) {
                    streamInfo.ActiveBackupPlayerType = backup.PlayerType;
                    console.log(`Blocking${(streamInfo.IsMidroll ? ' midroll ' : ' ')}ads (${backup.PlayerType})`);
                }
            } else {
                // No usable backup right now. Stay on the main playlist with its ads blanked rather than serving a backup which also has ads:
                // the player keeps its place in the stream and picks up by itself as soon as the live segments return.
                streamInfo.ActiveBackupPlayerType = null;
                const status = BackupPlayerTypes.map((x) => x + '=' + (streamInfo.BackupStatus[x] || 'loading')).join(', ') + ', recording=' + (streamInfo.Recording?.Status || 'off');
                if (mainInfo.HasAds && streamInfo.HoldingMainReason != status) {
                    streamInfo.HoldingMainReason = status;
                    console.log(`Blocking${(streamInfo.IsMidroll ? ' midroll ' : ' ')}ads (nothing ad-free to play: ${status})`);
                }
            }
            // TODO: Improve hevc stripping. It should always strip when there is a codec mismatch (both ways)
            const stripHevc = isHevc && streamInfo.ModifiedM3U8;
            if (IsAdStrippingEnabled || stripHevc) {
                textStr = stripAdSegments(textStr, stripHevc, streamInfo);
            }
        } else if (streamInfo.IsShowingAd) {
            console.log('Finished blocking ads');
            streamInfo.IsShowingAd = false;
            streamInfo.IsStrippingAdSegments = false;
            streamInfo.NumStrippedAdSegments = 0;
            streamInfo.ActiveBackupPlayerType = null;
            streamInfo.BackupSessions = Object.create(null);
            streamInfo.BackupStatus = Object.create(null);
            streamInfo.HoldingMainReason = null;
            streamInfo.HasReloadedForBackup = false;
            streamInfo.Recording = null;
            if (streamInfo.IsUsingModifiedM3U8 || ReloadPlayerAfterAd) {
                streamInfo.IsUsingModifiedM3U8 = false;
                streamInfo.LastPlayerReload = Date.now();
                postMessage({
                    key: 'ReloadPlayer'
                });
            } else {
                postMessage({
                    key: 'PauseResumePlayer'
                });
            }
        }
        postMessage({
            key: 'UpdateAdBlockBanner',
            isMidroll: streamInfo.IsMidroll,
            hasAds: streamInfo.IsShowingAd,
            isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
            numStrippedAdSegments: streamInfo.NumStrippedAdSegments,
            isUsingRecording: streamInfo.ActiveBackupPlayerType === 'recording'
        });
        const servedInfo = getPlaylistInfo(textStr);
        streamInfo.ServedEndSequence = servedInfo.EndSequence + servedInfo.NumPrefetch;
        if (!servedInfo.HasAds) {
            streamInfo.PlayerEndSequence = servedInfo.EndSequence;
        }
        return textStr;
    }
    function parseAttributes(str) {
        return Object.fromEntries(
            str.split(/(?:^|,)((?:[^=]*)=(?:"[^"]*"|[^,]*))/)
            .filter(Boolean)
            .map(x => {
                const idx = x.indexOf('=');
                const key = x.substring(0, idx);
                const value = x.substring(idx + 1);
                const num = Number(value);
                return [key, Number.isNaN(num) ? value.startsWith('"') ? JSON.parse(value) : value : num];
            }));
    }
    function getAccessToken(channelName, playerType, signedOut, videoID) {
        const body = {
            operationName: 'PlaybackAccessToken',
            variables: {
                isLive: !videoID,
                login: channelName,
                isVod: !!videoID,
                vodID: videoID || '',
                playerType: playerType,
                platform: playerType == 'autoplay' ? 'android' : 'web'
            },
            extensions: {
                persistedQuery: {
                    version:1,
                    sha256Hash:"ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9"
                }
            }
        };
        return gqlRequest(body, signedOut);
    }
    function gqlRequest(body, signedOut) {
        const createDeviceID = () => {
            let deviceID = '';
            const dcharacters = 'abcdefghijklmnopqrstuvwxyz0123456789';
            const dcharactersLength = dcharacters.length;
            for (let i = 0; i < 32; i++) {
                deviceID += dcharacters.charAt(Math.floor(Math.random() * dcharactersLength));
            }
            return deviceID;
        };
        GQLDeviceID = GQLDeviceID || createDeviceID();
        SignedOutDeviceID = SignedOutDeviceID || createDeviceID();
        const headers = signedOut ? {
            // Nothing which links the request to the account or the session of the page
            'Client-ID': ClientID,
            'X-Device-Id': SignedOutDeviceID,
            ...(ClientVersion && {'Client-Version': ClientVersion})
        } : {
            'Client-ID': ClientID,
            'X-Device-Id': GQLDeviceID,
            'Authorization': AuthorizationHeader,
            ...(ClientIntegrityHeader && {'Client-Integrity': ClientIntegrityHeader}),
            ...(ClientVersion && {'Client-Version': ClientVersion}),
            ...(ClientSession && {'Client-Session-Id': ClientSession})
        };
        return new Promise((resolve, reject) => {
            const requestId = Math.random().toString(36).substring(2, 15);
            const fetchRequest = {
                id: requestId,
                url: 'https://gql.twitch.tv/gql',
                options: {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers
                }
            };
            // Without a timeout a lost/slow response from the main thread would leave this pending forever (blocking the playlist)
            const timer = setTimeout(() => {
                if (pendingFetchRequests.has(requestId)) {
                    pendingFetchRequests.delete(requestId);
                    reject(new Error('gql request timed out'));
                }
            }, BackupRequestHardTimeout);
            pendingFetchRequests.set(requestId, {
                resolve: (value) => { clearTimeout(timer); resolve(value); },
                reject: (err) => { clearTimeout(timer); reject(err); }
            });
            postMessage({
                key: 'FetchRequest',
                value: fetchRequest
            });
        });
    }
    let playerForMonitoringBuffering = null;
    const playerBufferState = {
        channelName: null,
        hasStreamStarted: false,
        position: 0,
        bufferedPosition: 0,
        bufferDuration: 0,
        numSame: 0,
        lastFixTime: 0,
        lastFixVideoTime: null,
        lastFixWasPausePlay: false,
        isLive: true
    };
    function isStrippingAdsNow() {
        // The worker refreshes this every playlist request (~2s). If it stops reporting (worker torn down on channel change / reload)
        // treat the flag as stale, otherwise the buffering fix would stay disabled forever and a stuck stream would never recover.
        return isActivelyStrippingAds && lastStrippingUpdateTime > Date.now() - 10000;
    }
    function monitorPlayerBuffering() {
        if (playerForMonitoringBuffering) {
            try {
                const player = playerForMonitoringBuffering.player;
                const state = playerForMonitoringBuffering.state;
                if (!player.core) {
                    playerForMonitoringBuffering = null;
                } else if (state.props?.content?.type === 'live' && !player.isPaused() && !player.getHTMLVideoElement()?.ended && playerBufferState.lastFixTime <= Date.now() - PlayerBufferingMinRepeatDelay && !isStrippingAdsNow()) {
                    const m3u8Url = player.core?.state?.path;
                    if (m3u8Url) {
                      const fileName = new URL(m3u8Url).pathname.split('/').pop();
                      if (fileName?.endsWith('.m3u8')) {
                          const channelName = fileName.slice(0, -5);
                          if (playerBufferState.channelName != channelName) {
                              playerBufferState.channelName = channelName;
                              playerBufferState.hasStreamStarted = false;
                              playerBufferState.numSame = 0;
                              //console.log('Channel changed to ' + channelName);
                          }
                      }
                    }
                    if (player.getState() === 'Playing') {
                        playerBufferState.hasStreamStarted = true;
                    }
                    const position = player.core?.state?.position;
                    const bufferedPosition = player.core?.state?.bufferedPosition;
                    const bufferDuration = player.getBufferDuration();
                    if (position !== undefined && bufferedPosition !== undefined) {
                        //console.log('position:' + position + ' bufferDuration:' + bufferDuration + ' bufferPosition:' + bufferedPosition + ' state: ' + player.core?.state?.state + ' started: ' + playerBufferState.hasStreamStarted);
                        // NOTE: This could be improved. It currently lets the player fully eat the full buffer before it triggers pause/play
                        if (playerBufferState.hasStreamStarted &&
                            (!PlayerBufferingPrerollCheckEnabled || position > PlayerBufferingPrerollCheckOffset) &&
                            (playerBufferState.position == position || bufferDuration < PlayerBufferingDangerZone)  &&
                            playerBufferState.bufferedPosition == bufferedPosition &&
                            playerBufferState.bufferDuration >= bufferDuration &&
                            (position != 0 || bufferedPosition != 0 || bufferDuration != 0)
                        ) {
                            playerBufferState.numSame++;
                            if (playerBufferState.numSame == PlayerBufferingSameStateCount) {
                                // If the previous pause/play didn't get the stream moving again, escalate to a full player reload.
                                // This is judged from the actual <video> element (not the player's internal position, which can sit still
                                // during healthy low-latency playback) so a reload only happens when the picture is genuinely frozen.
                                const video = player.getHTMLVideoElement?.();
                                const videoTime = typeof video?.currentTime === 'number' ? video.currentTime : null;
                                const isVideoStalled = video != null && video.readyState < 3;// < HAVE_FUTURE_DATA
                                const pausePlayDidNotHelp = PlayerBufferingEscalateToReload &&
                                    playerBufferState.lastFixWasPausePlay &&
                                    playerBufferState.lastFixTime > Date.now() - PlayerBufferingEscalateWindow &&
                                    playerBufferState.lastFixVideoTime !== null && videoTime !== null &&
                                    Math.abs(videoTime - playerBufferState.lastFixVideoTime) < 1 &&
                                    isVideoStalled;
                                const isReload = PlayerBufferingDoPlayerReload || pausePlayDidNotHelp;
                                const isPausePlay = !isReload;
                                console.log('Attempt to fix buffering (' + (isReload ? 'reload' : 'pause/play') + ') position:' + playerBufferState.position + ' bufferedPosition:' + playerBufferState.bufferedPosition + ' bufferDuration:' + playerBufferState.bufferDuration + ' videoTime:' + videoTime + ' readyState:' + video?.readyState);
                                doTwitchPlayerTask(isPausePlay, isReload);
                                playerBufferState.lastFixTime = Date.now();
                                playerBufferState.lastFixVideoTime = videoTime;
                                playerBufferState.lastFixWasPausePlay = isPausePlay;
                                playerBufferState.numSame = 0;
                            }
                        } else {
                            playerBufferState.numSame = 0;
                        }
                        playerBufferState.position = position;
                        playerBufferState.bufferedPosition = bufferedPosition;
                        playerBufferState.bufferDuration = bufferDuration;
                    } else {
                        playerBufferState.numSame = 0;
                    }
                }
            } catch (err) {
                console.error('error when monitoring player for buffering: ' + err);
                playerForMonitoringBuffering = null;
            }
        }
        if (!playerForMonitoringBuffering) {
            const playerAndState = getPlayerAndState();
            if (playerAndState && playerAndState.player && playerAndState.state) {
                playerForMonitoringBuffering = {
                    player: playerAndState.player,
                    state: playerAndState.state
                };
            }
        }
        const isLive = playerForMonitoringBuffering?.state?.props?.content?.type === 'live';
        if (playerBufferState.isLive && !isLive) {
            updateAdblockBanner({
                hasAds: false
            });
        }
        playerBufferState.isLive = isLive;
        setTimeout(monitorPlayerBuffering, PlayerBufferingDelay);
    }
    function updateAdblockBanner(data) {
        const playerRootDiv = document.querySelector('.video-player');
        if (playerRootDiv != null) {
            let adBlockDiv = null;
            adBlockDiv = playerRootDiv.querySelector('.adblock-overlay');
            if (adBlockDiv == null) {
                adBlockDiv = document.createElement('div');
                adBlockDiv.className = 'adblock-overlay';
                adBlockDiv.innerHTML = '<div class="player-adblock-notice" style="color: white; background-color: rgba(0, 0, 0, 0.8); position: absolute; top: 0px; left: 0px; padding: 5px;"><p></p></div>';
                adBlockDiv.style.display = 'none';
                adBlockDiv.P = adBlockDiv.querySelector('p');
                playerRootDiv.appendChild(adBlockDiv);
            }
            if (adBlockDiv != null) {
                isActivelyStrippingAds = !!data.isStrippingAdSegments;
                lastStrippingUpdateTime = Date.now();
                adBlockDiv.P.textContent = 'Blocking' + (data.isMidroll ? ' midroll' : '') + ' ads' + (data.isStrippingAdSegments ? ' (stripping)' : data.isUsingRecording ? ' (slightly behind live)' : '');// + (data.numStrippedAdSegments > 0 ? ` (${data.numStrippedAdSegments})` : '');
                adBlockDiv.style.display = data.hasAds && playerBufferState.isLive ? 'block' : 'none';
            }
        }
    }
    function getPlayerAndState() {
        function findReactNode(root, constraint) {
            if (root.stateNode && constraint(root.stateNode)) {
                return root.stateNode;
            }
            let node = root.child;
            while (node) {
                const result = findReactNode(node, constraint);
                if (result) {
                    return result;
                }
                node = node.sibling;
            }
            return null;
        }
        function findReactRootNode() {
            let reactRootNode = null;
            const rootNode = document.querySelector('#root');
            if (rootNode && rootNode._reactRootContainer && rootNode._reactRootContainer._internalRoot && rootNode._reactRootContainer._internalRoot.current) {
                reactRootNode = rootNode._reactRootContainer._internalRoot.current;
            }
            if (reactRootNode == null && rootNode != null) {
                const containerName = Object.keys(rootNode).find(x => x.startsWith('__reactContainer'));
                if (containerName != null) {
                    reactRootNode = rootNode[containerName];
                }
            }
            return reactRootNode;
        }
        const reactRootNode = findReactRootNode();
        if (!reactRootNode) {
            return null;
        }
        let player = findReactNode(reactRootNode, node => node.setPlayerActive && node.props && node.props.mediaPlayerInstance);
        player = player && player.props && player.props.mediaPlayerInstance ? player.props.mediaPlayerInstance : null;
        if (player?.playerInstance) {
            player = player.playerInstance;
        }
        const playerState = findReactNode(reactRootNode, node => node.setSrc && node.setInitialPlaybackSettings);
        return  {
            player: player,
            state: playerState
        };
    }
    function doTwitchPlayerTask(isPausePlay, isReload) {
        const playerAndState = getPlayerAndState();
        if (!playerAndState) {
            console.log('Could not find react root');
            return;
        }
        const player = playerAndState.player;
        const playerState = playerAndState.state;
        if (!player) {
            console.log('Could not find player');
            return;
        }
        if (!playerState) {
            console.log('Could not find player state');
            return;
        }
        if (player.isPaused() || player.core?.paused) {
            return;
        }
        playerBufferState.lastFixTime = Date.now();
        playerBufferState.numSame = 0;
        if (isPausePlay) {
            player.pause();
            player.play();
            return;
        }
        if (isReload) {
            const lsKeyQuality = 'video-quality';
            const lsKeyMuted = 'video-muted';
            const lsKeyVolume = 'volume';
            let currentQualityLS = null;
            let currentMutedLS = null;
            let currentVolumeLS = null;
            try {
                currentQualityLS = localStorage.getItem(lsKeyQuality);
                currentMutedLS = localStorage.getItem(lsKeyMuted);
                currentVolumeLS = localStorage.getItem(lsKeyVolume);
                if (localStorageHookFailed && player?.core?.state) {
                    localStorage.setItem(lsKeyMuted, JSON.stringify({default:player.core.state.muted}));
                    localStorage.setItem(lsKeyVolume, player.core.state.volume);
                }
                if (localStorageHookFailed && player?.core?.state?.quality?.group) {
                    localStorage.setItem(lsKeyQuality, JSON.stringify({default:player.core.state.quality.group}));
                }
            } catch {}
            console.log('Reloading Twitch player');
            playerState.setSrc({ isNewMediaPlayerInstance: true, refreshAccessToken: true });
            postTwitchWorkerMessage('TriggeredPlayerReload');
            player.play();
            if (localStorageHookFailed && (currentQualityLS || currentMutedLS || currentVolumeLS)) {
                setTimeout(() => {
                    try {
                        if (currentQualityLS) {
                            localStorage.setItem(lsKeyQuality, currentQualityLS);
                        }
                        if (currentMutedLS) {
                            localStorage.setItem(lsKeyMuted, currentMutedLS);
                        }
                        if (currentVolumeLS) {
                            localStorage.setItem(lsKeyVolume, currentVolumeLS);
                        }
                    } catch {}
                }, 3000);
            }
            return;
        }
    }
    window.reloadTwitchPlayer = () => {
        doTwitchPlayerTask(false, true);
    };
    function postTwitchWorkerMessage(key, value) {
        twitchWorkers.forEach((worker) => {
            worker.postMessage({key: key, value: value});
        });
    }
    async function handleWorkerFetchRequest(fetchRequest) {
        try {
            const response = await window.realFetch(fetchRequest.url, fetchRequest.options);
            const responseBody = await response.text();
            const responseObject = {
                id: fetchRequest.id,
                status: response.status,
                statusText: response.statusText,
                headers: Object.fromEntries(response.headers.entries()),
                body: responseBody
            };
            return responseObject;
        } catch (error) {
            return {
                id: fetchRequest.id,
                error: error.message
            };
        }
    }
    function hookFetch() {
        const realFetch = window.fetch;
        window.realFetch = realFetch;
        window.fetch = function(url, init, ...args) {
            if (typeof url === 'string') {
                if (url.includes('gql')) {
                    let deviceId = init.headers['X-Device-Id'];
                    if (typeof deviceId !== 'string') {
                        deviceId = init.headers['Device-ID'];
                    }
                    if (typeof deviceId === 'string' && GQLDeviceID != deviceId) {
                        GQLDeviceID = deviceId;
                        postTwitchWorkerMessage('UpdateDeviceId', GQLDeviceID);
                    }
                    if (typeof init.headers['Client-Version'] === 'string' && init.headers['Client-Version'] !== ClientVersion) {
                        postTwitchWorkerMessage('UpdateClientVersion', ClientVersion = init.headers['Client-Version']);
                    }
                    if (typeof init.headers['Client-Session-Id'] === 'string' && init.headers['Client-Session-Id'] !== ClientSession) {
                        postTwitchWorkerMessage('UpdateClientSession', ClientSession = init.headers['Client-Session-Id']);
                    }
                    if (typeof init.headers['Client-Integrity'] === 'string' && init.headers['Client-Integrity'] !== ClientIntegrityHeader) {
                        postTwitchWorkerMessage('UpdateClientIntegrityHeader', ClientIntegrityHeader = init.headers['Client-Integrity']);
                    }
                    if (typeof init.headers['Authorization'] === 'string' && init.headers['Authorization'] !== AuthorizationHeader) {
                        postTwitchWorkerMessage('UpdateAuthorizationHeader', AuthorizationHeader = init.headers['Authorization']);
                    }
                    // Get rid of mini player above chat - TODO: Reject this locally instead of having server reject it
                    if (init && typeof init.body === 'string' && init.body.includes('PlaybackAccessToken') && init.body.includes('picture-by-picture')) {
                        init.body = '';
                    }
                    if (ForceAccessTokenPlayerType && typeof init.body === 'string' && init.body.includes('PlaybackAccessToken')) {
                        let replacedPlayerType = '';
                        const newBody = JSON.parse(init.body);
                        if (Array.isArray(newBody)) {
                            for (let i = 0; i < newBody.length; i++) {
                                if (newBody[i]?.variables?.playerType && newBody[i]?.variables?.playerType !== ForceAccessTokenPlayerType) {
                                    replacedPlayerType = newBody[i].variables.playerType;
                                    newBody[i].variables.playerType = ForceAccessTokenPlayerType;
                                }
                            }
                        } else {
                            if (newBody?.variables?.playerType && newBody?.variables?.playerType !== ForceAccessTokenPlayerType) {
                                replacedPlayerType = newBody.variables.playerType;
                                newBody.variables.playerType = ForceAccessTokenPlayerType;
                            }
                        }
                        if (replacedPlayerType) {
                            console.log(`Replaced '${replacedPlayerType}' player type with '${ForceAccessTokenPlayerType}' player type`);
                            init.body = JSON.stringify(newBody);
                        }
                    }
                }
            }
            return realFetch.apply(this, arguments);
        };
    }
    function onContentLoaded() {
        // This stops Twitch from pausing the player when in another tab and an ad shows.
        // Taken from https://github.com/saucettv/VideoAdBlockForTwitch/blob/cefce9d2b565769c77e3666ac8234c3acfe20d83/chrome/content.js#L30
        try {
            Object.defineProperty(document, 'visibilityState', {
                get() {
                    return 'visible';
                }
            });
        }catch{}
        let hidden = document.__lookupGetter__('hidden');
        let webkitHidden = document.__lookupGetter__('webkitHidden');
        try {
            Object.defineProperty(document, 'hidden', {
                get() {
                    return false;
                }
            });
        }catch{}
        const block = e => {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
        };
        let wasVideoPlaying = true;
        const visibilityChange = e => {
            const isChrome = typeof chrome !== 'undefined';
            const videos = document.getElementsByTagName('video');
            if (videos.length > 0) {
                if (hidden.apply(document) === true || (webkitHidden && webkitHidden.apply(document) === true)) {
                    wasVideoPlaying = !videos[0].paused && !videos[0].ended;
                } else {
                    if (!playerBufferState.hasStreamStarted) {
                        //console.log('Tab focused. Stream should be active');
                        playerBufferState.hasStreamStarted = true;
                    }
                    if (isChrome && wasVideoPlaying && !videos[0].ended && videos[0].paused && videos[0].muted) {
                        videos[0].play();
                    }
                }
            }
            block(e);
        };
        document.addEventListener('visibilitychange', visibilityChange, true);
        document.addEventListener('webkitvisibilitychange', visibilityChange, true);
        document.addEventListener('mozvisibilitychange', visibilityChange, true);
        document.addEventListener('hasFocus', block, true);
        try {
            if (/Firefox/.test(navigator.userAgent)) {
                Object.defineProperty(document, 'mozHidden', {
                    get() {
                        return false;
                    }
                });
            } else {
                Object.defineProperty(document, 'webkitHidden', {
                    get() {
                        return false;
                    }
                });
            }
        }catch{}
        // Hooks for preserving volume / resolution
        try {
            const keysToCache = [
                'video-quality',
                'video-muted',
                'volume',
                'lowLatencyModeEnabled',// Low Latency
                'persistenceEnabled',// Mini Player
            ];
            const cachedValues = new Map();
            for (let i = 0; i < keysToCache.length; i++) {
                cachedValues.set(keysToCache[i], localStorage.getItem(keysToCache[i]));
            }
            const realSetItem = localStorage.setItem;
            localStorage.setItem = function(key, value) {
                if (cachedValues.has(key)) {
                    cachedValues.set(key, value);
                }
                realSetItem.apply(this, arguments);
            };
            const realGetItem = localStorage.getItem;
            localStorage.getItem = function(key) {
                if (cachedValues.has(key)) {
                    return cachedValues.get(key);
                }
                return realGetItem.apply(this, arguments);
            };
            if (!localStorage.getItem.toString().includes(Object.keys({cachedValues})[0])) {
                // These hooks are useful to preserve player state on player reload
                // Firefox doesn't allow hooking of localStorage functions but chrome does
                localStorageHookFailed = true;
            }
        } catch (err) {
            console.log('localStorageHooks failed ' + err)
            localStorageHookFailed = true;
        }
    }
    declareOptions(window);
    hookWindowWorker();
    hookFetch();
    if (PlayerBufferingFix) {
        monitorPlayerBuffering();
    }
    if (document.readyState === "complete" || document.readyState === "loaded" || document.readyState === "interactive") {
        onContentLoaded();
    } else {
        window.addEventListener("DOMContentLoaded", function() {
            onContentLoaded();
        });
    }
    window.simulateAds = (depth) => {
        if (depth === undefined || depth < 0) {
            console.log('Ad depth paramter required (0 = no simulated ad, 1+ = use backup player for given depth)');
            return;
        }
        postTwitchWorkerMessage('SimulateAds', depth);
    };
    window.allSegmentsAreAdSegments = () => {
        postTwitchWorkerMessage('AllSegmentsAreAdSegments');
    };
})();
