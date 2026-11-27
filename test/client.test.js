// JellyfinClient unit & mock-server tests (run after `npx tsc`)
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const JellyfinClient = require("../dist/jellyfin/client").default;
const { redactUrlSecrets, resolveCollectionSort } = require("../dist/jellyfin/client");

function extractQuery(url) {
    const out = {};
    for (const key of new Set(url.searchParams.keys())) {
        out[key] = url.searchParams.getAll(key).join(",");
    }
    return out;
}

function startMockJellyfin() {
    let authCount = 0;
    let currentToken = "token-1";
    let failFirstViewsWith401 = false;
    let failFirstStreamWith401 = false;
    let lastLibraryQuery = null;
    let lastCollectionsListQuery = null;
    const collectionQueries = {};
    let lastFallbackSeasonQuery = null;
    const showsRequests = [];

    const server = http.createServer((req, res) => {
        const url = new URL(req.url, "http://127.0.0.1");

        if (req.method === "POST" && url.pathname === "/Users/AuthenticateByName") {
            authCount++;
            currentToken = `token-${authCount}`;
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    AccessToken: currentToken,
                    User: { Id: "user-123", Name: "vrchat" },
                }),
            );
            return;
        }

        if (url.pathname === "/Users/user-123/Views") {
            if (failFirstViewsWith401) {
                failFirstViewsWith401 = false;
                res.writeHead(401, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Unauthorized" }));
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    Items: [{ Id: "lib-1", Name: "Movies", CollectionType: "movies" }],
                }),
            );
            return;
        }

        if (url.pathname === "/Genres") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    Items: [
                        { Id: "g-action", Name: "Action" },
                        { Id: "g-scifi", Name: "Science Fiction" },
                    ],
                }),
            );
            return;
        }

        if (url.pathname === "/Shows/show-1/Seasons") {
            showsRequests.push({ path: url.pathname, query: extractQuery(url) });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    Items: [
                        {
                            Id: "season-1",
                            Name: "Season 1",
                            IndexNumber: 1,
                            ImageTags: { Primary: "s1tag" },
                            SeriesId: "show-1",
                            SeriesPrimaryImageTag: "showtag",
                        },
                        {
                            Id: "season-2",
                            Name: "Season 2",
                            IndexNumber: 2,
                            ImageTags: {},
                            SeriesId: "show-1",
                            SeriesPrimaryImageTag: "showtag",
                        },
                    ],
                }),
            );
            return;
        }

        if (url.pathname === "/Shows/show-1/Episodes") {
            showsRequests.push({ path: url.pathname, query: extractQuery(url) });
            const seasonId = url.searchParams.get("seasonId");
            res.writeHead(200, { "Content-Type": "application/json" });
            if (seasonId === "season-1") {
                res.end(
                    JSON.stringify({
                        Items: [
                            {
                                Id: "ep-1",
                                Name: "Pilot",
                                Type: "Episode",
                                IndexNumber: 1,
                                ParentIndexNumber: 1,
                                SeasonName: "Season 1",
                                MediaStreams: [],
                            },
                        ],
                    }),
                );
            } else {
                res.end(JSON.stringify({ Items: [] }));
            }
            return;
        }

        if (url.pathname === "/Items") {
            if (url.searchParams.get("ids") === "col-1") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(
                    JSON.stringify({
                        Items: [{ Id: "col-1", Name: "Dragon Ball Collection", Type: "BoxSet", DisplayOrder: "PremiereDate" }],
                    }),
                );
                return;
            }
            if (url.searchParams.get("ids") === "col-sortname") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(
                    JSON.stringify({
                        Items: [{ Id: "col-sortname", Name: "Custom Order Collection", Type: "BoxSet", DisplayOrder: "SortName" }],
                    }),
                );
                return;
            }
            if (url.searchParams.get("parentId") === "lib-tv") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(
                    JSON.stringify({
                        Items: [
                            { Id: "anime-dub", Name: "Cowboy Bebop", Type: "Series", Tags: ["Anime"] },
                            { Id: "anime-sub", Name: "Sub Only Anime", Type: "Series", Genres: ["Anime"] },
                            { Id: "normal-tv", Name: "Breaking Bad", Type: "Series", Genres: ["Drama"] },
                        ],
                    }),
                );
                return;
            }
            if (url.searchParams.get("parentId") === "anime-dub" && url.searchParams.get("includeItemTypes") === "Episode") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(
                    JSON.stringify({
                        Items: [
                            {
                                Id: "cb-ep1",
                                Type: "Episode",
                                MediaStreams: [
                                    { Index: 1, Type: "Audio", Language: "jpn" },
                                    { Index: 2, Type: "Audio", Language: "eng" },
                                ],
                            },
                        ],
                    }),
                );
                return;
            }
            if (url.searchParams.get("parentId") === "anime-sub" && url.searchParams.get("includeItemTypes") === "Episode") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(
                    JSON.stringify({
                        Items: [
                            {
                                Id: "sub-ep1",
                                Type: "Episode",
                                MediaStreams: [{ Index: 1, Type: "Audio", Language: "jpn" }],
                            },
                        ],
                    }),
                );
                return;
            }
            if (url.searchParams.get("includeItemTypes") === "BoxSet") {
                lastCollectionsListQuery = extractQuery(url);
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(
                    JSON.stringify({
                        Items: [
                            {
                                Id: "col-1",
                                Name: "Dragon Ball Collection",
                                Type: "BoxSet",
                                ChildCount: 15,
                                ImageTags: { Primary: "coltag1" },
                            },
                        ],
                    }),
                );
                return;
            }
            if (url.searchParams.get("parentId") === "col-1") {
                collectionQueries["col-1"] = extractQuery(url);
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(
                    JSON.stringify({
                        Items: [
                            {
                                Id: "movie-1",
                                Name: "Broly",
                                Type: "Movie",
                                ImageTags: { Primary: "m1tag" },
                                MediaStreams: [],
                            },
                            {
                                Id: "show-1",
                                Name: "DBZ",
                                Type: "Series",
                                ImageTags: { Primary: "showtag" },
                            },
                        ],
                    }),
                );
                return;
            }
            if (url.searchParams.get("parentId") === "col-sortname") {
                collectionQueries["col-sortname"] = extractQuery(url);
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(
                    JSON.stringify({
                        Items: [
                            {
                                Id: "movie-a",
                                Name: "Alpha",
                                Type: "Movie",
                                MediaStreams: [],
                            },
                        ],
                    }),
                );
                return;
            }
            if (url.searchParams.get("parentId") === "season-1") {
                lastFallbackSeasonQuery = extractQuery(url);
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(
                    JSON.stringify({
                        Items: [
                            {
                                Id: "ep-1",
                                Name: "Pilot",
                                Type: "Episode",
                                IndexNumber: 1,
                                MediaStreams: [],
                            },
                        ],
                    }),
                );
                return;
            }
            if (url.searchParams.get("parentId") === "season-2") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ Items: [] }));
                return;
            }
            if (url.searchParams.get("parentId") === "lib-1") {
                lastLibraryQuery = extractQuery(url);
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    Items: [
                        {
                            Id: "movie-1",
                            Name: "Test Anime",
                            Type: "Movie",
                            MediaStreams: [
                                { Index: 0, Type: "Video", Codec: "h264", BitRate: 12500000, Width: 1920, Height: 1080 },
                                {
                                    Index: 1,
                                    Type: "Audio",
                                    Language: "jpn",
                                    DisplayTitle: "Japanese - AAC - Stereo - Default",
                                    Codec: "aac",
                                    Channels: 2,
                                    ChannelLayout: "stereo",
                                    IsDefault: true,
                                },
                                {
                                    Index: 2,
                                    Type: "Audio",
                                    Language: "eng",
                                    Title: "English Dub",
                                    Codec: "ac3",
                                    Channels: 6,
                                    ChannelLayout: "5.1",
                                    IsDefault: false,
                                },
                                {
                                    Index: 3,
                                    Type: "Subtitle",
                                    Language: "eng",
                                    DisplayTitle: "English - ASS",
                                    Codec: "ass",
                                    IsDefault: true,
                                    IsForced: false,
                                    IsExternal: true,
                                    IsTextSubtitleStream: true,
                                },
                            ],
                        },
                    ],
                }),
            );
            return;
        }

        if (url.pathname === "/Videos/movie-1/stream") {
            if (failFirstStreamWith401) {
                failFirstStreamWith401 = false;
                res.writeHead(401, { "Content-Type": "text/plain" });
                res.end("Unauthorized");
                return;
            }
            res.writeHead(200, { "Content-Type": "video/mp4" });
            res.end(`stream-ok:${url.searchParams.get("api_key")}`);
            return;
        }

        if (url.pathname === "/Items/no-streams") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ Id: "no-streams" }));
            return;
        }

        res.writeHead(404);
        res.end("Not found");
    });

    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const port = server.address().port;
            resolve({
                server,
                baseUrl: `http://127.0.0.1:${port}`,
                getAuthCount: () => authCount,
                getLastLibraryQuery: () => lastLibraryQuery,
                getLastCollectionsListQuery: () => lastCollectionsListQuery,
                getCollectionQuery: (id) => collectionQueries[id],
                getLastFallbackSeasonQuery: () => lastFallbackSeasonQuery,
                getShowsRequests: () => showsRequests,
                triggerViews401: () => {
                    failFirstViewsWith401 = true;
                },
                triggerStream401: () => {
                    failFirstStreamWith401 = true;
                },
            });
        });
    });
}

describe("JellyfinClient fixes", () => {
    it("maps Jellyfin collection DisplayOrder metadata to the matching SortBy / SortOrder", () => {
        assert.deepEqual(resolveCollectionSort(undefined), {
            sortBy: ["PremiereDate", "ProductionYear", "SortName"],
            sortOrder: ["Ascending"],
        });
        assert.deepEqual(resolveCollectionSort("Default"), {
            sortBy: ["PremiereDate", "ProductionYear", "SortName"],
            sortOrder: ["Ascending"],
        });
        assert.deepEqual(resolveCollectionSort("PremiereDate"), {
            sortBy: ["PremiereDate", "ProductionYear", "SortName"],
            sortOrder: ["Ascending"],
        });
        assert.deepEqual(resolveCollectionSort("SortName"), {
            sortBy: ["SortName", "ProductionYear"],
            sortOrder: ["Ascending"],
        });
        assert.deepEqual(resolveCollectionSort("DateCreated"), {
            sortBy: ["DateCreated", "SortName"],
            sortOrder: ["Ascending"],
        });
        assert.deepEqual(resolveCollectionSort("CommunityRating"), {
            sortBy: ["CommunityRating", "SortName"],
            sortOrder: ["Descending"],
        });
    });

    it("omits audio/subtitle track params when unselected, includes them when selected, and redacts api_key", () => {
        const client = new JellyfinClient("http://jellyfin:8096///", "user", "pass");
        const defaultUrl = client.buildVideoStreamUrl("abc123");
        assert.equal(defaultUrl.searchParams.has("audioStreamIndex"), false);
        assert.equal(defaultUrl.searchParams.has("SubtitleMethod"), false);
        assert.equal(defaultUrl.searchParams.has("SubtitleCodec"), false);
        assert.equal(defaultUrl.searchParams.has("SubtitleStreamIndex"), false);
        assert.equal(defaultUrl.searchParams.has("videoBitrate"), false);
        assert.equal(defaultUrl.searchParams.has("maxWidth"), false);
        assert.equal(defaultUrl.searchParams.has("maxHeight"), false);
        assert.equal(defaultUrl.searchParams.get("videoCodec"), "h264");

        const audioOnlyUrl = client.buildVideoStreamUrl("abc123", {
            audioStreamIndex: 2,
            videoBitrate: 6500000,
            maxWidth: 1920,
            maxHeight: 1080,
        });
        assert.equal(audioOnlyUrl.searchParams.get("audioStreamIndex"), "2");
        assert.equal(audioOnlyUrl.searchParams.get("videoBitrate"), "6500000");
        assert.equal(audioOnlyUrl.searchParams.get("maxWidth"), "1920");
        assert.equal(audioOnlyUrl.searchParams.get("maxHeight"), "1080");
        assert.equal(audioOnlyUrl.searchParams.has("SubtitleMethod"), false);

        const withBothUrl = client.buildVideoStreamUrl(
            "abc123",
            {
                audioStreamIndex: 1,
                subtitleStreamIndex: 3,
                mediaSourceId: "ms-abc123",
                playSessionId: "ps-123456",
            },
            "proxy1234567890",
        );
        assert.equal(withBothUrl.searchParams.get("static"), "false");
        assert.equal(withBothUrl.searchParams.get("mediaSourceId"), "ms-abc123");
        assert.equal(withBothUrl.searchParams.get("playSessionId"), "ps-123456");
        assert.equal(withBothUrl.searchParams.get("deviceId"), "vrchat-jellyfin-proxy1234567");
        assert.equal(withBothUrl.searchParams.get("audioStreamIndex"), "1");
        assert.equal(withBothUrl.searchParams.get("SubtitleMethod"), "Encode");
        assert.equal(withBothUrl.searchParams.get("SubtitleStreamIndex"), "3");
        assert.equal(withBothUrl.searchParams.get("alwaysBurnInSubtitleWhenTranscoding"), "true");
        assert.equal(withBothUrl.searchParams.get("allowVideoStreamCopy"), "false");
        assert.equal(withBothUrl.searchParams.get("enableAutoStreamCopy"), "false");
        assert.equal(withBothUrl.searchParams.has("SubtitleCodec"), false);

        const embedSubUrl = client.buildVideoStreamUrl("abc123", {
            subtitleStreamIndex: 3,
            subtitleMethod: "Embed",
        });
        assert.equal(embedSubUrl.searchParams.get("SubtitleMethod"), "Embed");
        assert.equal(embedSubUrl.searchParams.get("SubtitleCodec"), "srt");
        assert.equal(embedSubUrl.searchParams.get("SubtitleStreamIndex"), "3");
        assert.equal(embedSubUrl.searchParams.has("alwaysBurnInSubtitleWhenTranscoding"), false);
        assert.equal(embedSubUrl.searchParams.has("allowVideoStreamCopy"), false);

        const dropSubUrl = client.buildVideoStreamUrl("abc123", {
            subtitleStreamIndex: 3,
            subtitleMethod: "Drop",
        });
        assert.equal(dropSubUrl.searchParams.get("SubtitleMethod"), "Drop");
        assert.equal(dropSubUrl.searchParams.has("SubtitleStreamIndex"), false);
        assert.equal(dropSubUrl.searchParams.has("SubtitleCodec"), false);

        withBothUrl.searchParams.set("api_key", "super-secret-token");
        const redacted = redactUrlSecrets(withBothUrl);
        assert.equal(redacted.includes("super-secret-token"), false);
        assert.match(redacted, /api_key=REDACTED/);
    });

    it("configures HLS master URL for subtitle baking (burn-in) vs stream copy", () => {
        const client = new JellyfinClient("http://jellyfin:8096", "user", "pass");

        const noSubUrl = client.buildHlsMasterUrl("abc123", "proxy1234567890", {
            audioStreamIndex: 1,
        });
        assert.equal(noSubUrl.searchParams.get("allowVideoStreamCopy"), "true");
        assert.equal(noSubUrl.searchParams.get("enableAutoStreamCopy"), "true");
        assert.equal(noSubUrl.searchParams.get("subtitleMethod"), "Drop");
        assert.equal(noSubUrl.searchParams.get("enableSubtitlesInManifest"), "false");
        assert.equal(noSubUrl.searchParams.has("subtitleStreamIndex"), false);
        assert.equal(noSubUrl.searchParams.has("alwaysBurnInSubtitleWhenTranscoding"), false);
        assert.equal(noSubUrl.searchParams.has("maxWidth"), false);
        assert.equal(noSubUrl.searchParams.has("maxHeight"), false);

        const bakedUrl = client.buildHlsMasterUrl("abc123", "proxy1234567890", {
            audioStreamIndex: 1,
            subtitleStreamIndex: 3,
        });
        assert.equal(bakedUrl.searchParams.get("allowVideoStreamCopy"), "false");
        assert.equal(bakedUrl.searchParams.get("enableAutoStreamCopy"), "false");
        assert.equal(bakedUrl.searchParams.get("subtitleMethod"), "Encode");
        assert.equal(bakedUrl.searchParams.get("subtitleStreamIndex"), "3");
        assert.equal(bakedUrl.searchParams.get("alwaysBurnInSubtitleWhenTranscoding"), "true");
        assert.equal(bakedUrl.searchParams.get("enableSubtitlesInManifest"), "false");

        // HLS must never send SubtitleMethod=Embed (which makes Jellyfin emit raw `-map 0:<subIdx>`
        // into fMP4/TS segments and crash FFmpeg with exit code 234)
        const embedUrl = client.buildHlsMasterUrl("abc123", "proxy1234567890", {
            subtitleStreamIndex: 3,
            subtitleMethod: "Embed",
        });
        assert.equal(embedUrl.searchParams.get("allowVideoStreamCopy"), "true");
        assert.equal(embedUrl.searchParams.get("enableAutoStreamCopy"), "true");
        assert.equal(embedUrl.searchParams.get("subtitleMethod"), "Drop");
        assert.equal(embedUrl.searchParams.get("enableSubtitlesInManifest"), "false");
        assert.equal(embedUrl.searchParams.has("subtitleStreamIndex"), false);
        assert.equal(embedUrl.searchParams.has("alwaysBurnInSubtitleWhenTranscoding"), false);

        const uniformQueueUrl = client.buildHlsMasterUrl("abc123", "proxy1234567890", {
            segmentContainer: "ts",
            segmentLength: 6,
            uniformTranscode: true,
            videoBitrate: 8500000,
            maxWidth: 3840,
            maxHeight: 2160,
        });
        assert.equal(uniformQueueUrl.searchParams.get("segmentContainer"), "ts");
        assert.equal(uniformQueueUrl.searchParams.get("segmentLength"), "6");
        assert.equal(uniformQueueUrl.searchParams.get("videoBitrate"), "8500000");
        assert.equal(uniformQueueUrl.searchParams.get("maxWidth"), "3840");
        assert.equal(uniformQueueUrl.searchParams.get("maxHeight"), "2160");
        assert.equal(uniformQueueUrl.searchParams.get("allowVideoStreamCopy"), "false");
        assert.equal(uniformQueueUrl.searchParams.get("allowAudioStreamCopy"), "false");
        assert.equal(uniformQueueUrl.searchParams.get("enableAutoStreamCopy"), "false");
        assert.equal(uniformQueueUrl.searchParams.get("requireAvc"), "true");
        assert.equal(uniformQueueUrl.searchParams.get("audioSampleRate"), "48000");
    });

    it("deduplicates concurrent authenticate() calls and auto-recovers from 401 responses", async () => {
        const mock = await startMockJellyfin();
        try {
            const client = new JellyfinClient(mock.baseUrl, "vrchat", "secret");

            // Concurrent authenticate calls should only perform one login
            const [r1, r2] = await Promise.all([client.authenticate(), client.authenticate()]);
            assert.equal(r1, true);
            assert.equal(r2, true);
            assert.equal(mock.getAuthCount(), 1);
            assert.equal(client.apiKey, "token-1");

            // Simulate Jellyfin restart invalidating the token on SDK API call
            mock.triggerViews401();
            const libs = await client.getLibraries();
            assert.equal(libs.length, 1);
            assert.equal(libs[0].name, "Movies");
            assert.equal(mock.getAuthCount(), 2);
            assert.equal(client.apiKey, "token-2");

            // Simulate Jellyfin returning 401 on video stream fetch
            mock.triggerStream401();
            const streamRes = await client.getVideoStream("movie-1");
            assert.equal(streamRes.status, 200);
            const streamText = await streamRes.text();
            assert.equal(streamText, "stream-ok:token-3");
            assert.equal(mock.getAuthCount(), 3);

            // Verify audioTracks, subtitles, source videoBitrate, resolution, Jellyfin SortName rules, and default collection grouping
            const items = await client.getLibraryItems("lib-1");
            assert.equal(items.length, 1);
            assert.equal(mock.getLastLibraryQuery().collapseBoxSetItems, "true");
            assert.equal(mock.getLastLibraryQuery().excludeItemTypes, undefined);
            assert.equal(mock.getLastLibraryQuery().sortBy, "SortName,ProductionYear");
            assert.equal(mock.getLastLibraryQuery().sortOrder, "Ascending");
            assert.equal(items[0].videoBitrate, 12500000);
            assert.equal(items[0].videoWidth, 1920);
            assert.equal(items[0].videoHeight, 1080);

            // Verify ungrouped library fetch passes collapseBoxSetItems=false and excludes BoxSet
            await client.getLibraryItems("lib-1", undefined, 50, 0, false);
            assert.equal(mock.getLastLibraryQuery().collapseBoxSetItems, "false");
            assert.equal(mock.getLastLibraryQuery().excludeItemTypes, "BoxSet");

            // Verify genre fetching and genreIds filtering on library items
            const libGenres = await client.getLibraryGenres("lib-1");
            assert.deepEqual(libGenres, [
                { id: "g-action", name: "Action" },
                { id: "g-scifi", name: "Science Fiction" },
            ]);
            await client.getLibraryItems("lib-1", undefined, 50, 0, true, ["g-action"]);
            assert.equal(mock.getLastLibraryQuery().genreIds, "g-action");

            // Verify DUB / SUB badge flags for anime series only
            const tvItems = await client.getLibraryItems("lib-tv");
            assert.equal(tvItems.length, 3);
            assert.equal(tvItems[0].hasEnglishDub, true);
            assert.equal(tvItems[0].isAnimeSubOnly, false);
            assert.equal(tvItems[1].hasEnglishDub, false);
            assert.equal(tvItems[1].isAnimeSubOnly, true);
            assert.equal(tvItems[2].hasEnglishDub, false);
            assert.equal(tvItems[2].isAnimeSubOnly, false);
            assert.equal(items[0].audioTracks.length, 2);
            assert.equal(items[0].audioTracks[0].index, 1);
            assert.equal(items[0].audioTracks[0].isDefault, true);
            assert.equal(items[0].audioTracks[0].displayTitle, "Japanese - AAC - Stereo - Default");
            assert.equal(items[0].audioTracks[1].index, 2);
            assert.equal(items[0].audioTracks[1].title, "English Dub");
            assert.equal(items[0].subtitles.length, 1);
            assert.equal(items[0].subtitles[0].displayTitle, "English - ASS");
            assert.equal(items[0].subtitles[0].isExternal, true);
            assert.equal(items[0].subtitles[0].isText, true);

            // Missing MediaStreams should safely return empty array
            const subs = await client.getSubtitleStreams("no-streams");
            assert.deepEqual(subs, []);

            // Verify seasons use Jellyfin's official TvShowsApi.getSeasons and fall back to Series Primary poster
            const seasons = await client.getTVShowSeasons("show-1");
            assert.equal(seasons.length, 2);
            assert.equal(seasons[0].thumbnailUrl, "/img/season-1?type=Primary&tag=s1tag&maxWidth=300&maxHeight=450");
            assert.equal(seasons[1].thumbnailUrl, "/img/show-1?type=Primary&tag=showtag&maxWidth=300&maxHeight=450");
            assert.equal(
                mock.getShowsRequests().some((r) => r.path === "/Shows/show-1/Seasons"),
                true,
            );

            // Verify fallback getSeasonEpisodes without seriesId passes Jellyfin episode sort order
            const fallbackEps = await client.getSeasonEpisodes("season-1");
            assert.equal(fallbackEps.length, 1);
            assert.equal(mock.getLastFallbackSeasonQuery().sortBy, "ParentIndexNumber,IndexNumber,SortName");
            assert.equal(mock.getLastFallbackSeasonQuery().sortOrder, "Ascending");

            // Verify Collections (BoxSet) return poster URLs, item counts, and SortName sorting
            const collections = await client.getCollections();
            assert.equal(collections.length, 1);
            assert.equal(collections[0].name, "Dragon Ball Collection");
            assert.equal(collections[0].childCount, 15);
            assert.equal(collections[0].thumbnailUrl, "/img/col-1?type=Primary&tag=coltag1&maxWidth=300&maxHeight=450");
            assert.equal(mock.getLastCollectionsListQuery().sortBy, "SortName,ProductionYear");
            assert.equal(mock.getLastCollectionsListQuery().sortOrder, "Ascending");

            // Verify getCollectionItems honors each collection's Jellyfin DisplayOrder metadata
            await client.getCollectionItems("col-sortname");
            assert.equal(mock.getCollectionQuery("col-sortname").sortBy, "SortName,ProductionYear");
            assert.equal(mock.getCollectionQuery("col-sortname").sortOrder, "Ascending");

            // Verify getCollectionPlayableItems respects DisplayOrder (PremiereDate) and expands series via TvShowsApi.getEpisodes
            const colPlayable = await client.getCollectionPlayableItems("col-1");
            assert.equal(mock.getCollectionQuery("col-1").sortBy, "PremiereDate,ProductionYear,SortName");
            assert.equal(mock.getCollectionQuery("col-1").sortOrder, "Ascending");
            assert.equal(
                mock.getShowsRequests().some(
                    (r) => r.path === "/Shows/show-1/Episodes" && r.query.seasonId === "season-1",
                ),
                true,
            );
            assert.equal(colPlayable.length, 2);
            assert.equal(colPlayable[0].itemId, "movie-1");
            assert.equal(colPlayable[0].name, "Broly");
            assert.equal(colPlayable[1].itemId, "ep-1");
            assert.equal(colPlayable[1].name, "S01E01: Pilot");
            assert.equal(colPlayable[1].contextLabel, "DBZ · Season 1");
        } finally {
            mock.server.close();
        }
    });
});
