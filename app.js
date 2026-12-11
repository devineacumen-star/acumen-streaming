"use strict";

/*
  AcumenFx frontend.
  TMDB provides metadata and images, not video streams.

  Expected Worker TV routes:
    GET /api/tv/popular?page=1
    GET /api/tv/search?query=Prison%20Break&page=1
    GET /api/tv/:id
    GET /api/tv/:id/season/:seasonNumber

  Existing movie routes:
    GET /api/movies/popular?page=1
    GET /api/movies/search?query=...
    GET /api/movies/:id
*/

const apiBase = "https://acumenfx-tmdb.devineacumen.workers.dev";
const imageBase = "https://image.tmdb.org/t/p";

const PLAYER_CONFIG = {
  vidsrc: {
    name: "AnyEmbed",
    movieUrl: id =>
      `https://anyembed.xyz/embed/tmdb-movie-${encodeURIComponent(id)}`,
    tvUrl: (id, season, episode) =>
      `https://anyembed.xyz/embed/tmdb-tv-${encodeURIComponent(id)}-${season}-${episode}`
  },
  embedSu: {
    name: "Embed.su",
    movieUrl: "",
    tvUrl: ""
  }
};

const $ = selector => document.querySelector(selector);

let saved = new Map();
let historyList = [];
let librarySaveQueue = Promise.resolve();
let librarySaveFailed = false;
let currentDetail = null;
let currentType = "movie";
let browseMode = "all";
let currentPage = 1;
let totalPages = 1;
let searchTimer = null;
let requestVersion = 0;
let activePlayer = "vidsrc";
let currentPlayback = null;
let currentHero = null;
let allMovies = [];
let allTV = [];
let searchActive = false;
const seasonCache = new Map();

const hero = {
  img: $("#hero-img"),
  title: $("#hero-title"),
  overview: $("#hero-overview"),
  year: $("#hero-year"),
  rate: $("#hero-rate"),
  kind: $("#hero-kind"),
  play: $("#hero-play"),
  details: $("#hero-details"),
  save: $("#hero-save")
};

/* ---------- Local storage ---------- */

function readSaved(list = []) {
  try {
    if (!Array.isArray(list)) return new Map();
    return new Map(list.filter(x => x && x.id)
      .map(x => [`${x.media_type || "movie"}:${Number(x.id)}`, x]));
  } catch { return new Map(); }
}
function readHistory(list = []) {
  try {
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}
function setLibrarySaveStatus(failed) {
  librarySaveFailed = failed;
  const status = $("#library-save-status");
  if (status) status.hidden = !failed;
}
function queueLibrarySave() {
  const token = localStorage.getItem("acumenfx_session");
  if (!token) return;

  const snapshot = {
    watchlist: [...saved.values()],
    history: historyList.slice(0, 30)
  };

  const save = librarySaveQueue
    .catch(() => {})
    .then(() => accountRequest("/api/library", snapshot, token));
  librarySaveQueue = save;
  save.then(() => {
    setLibrarySaveStatus(false);
  }).catch(error => {
    console.error("Saved library could not be updated:", error);
    setLibrarySaveStatus(true);
  });
}
function persistSaved() {
  queueLibrarySave();
  updateCounts();
}
function persistHistory() {
  queueLibrarySave();
}

$("#library-save-retry")?.addEventListener("click", () => {
  setLibrarySaveStatus(false);
  queueLibrarySave();
});
function updateCounts() {
  $("#list-count").textContent = saved.size;
}
function mediaKey(type, id) {
  return `${type === "tv" ? "tv" : "movie"}:${Number(id)}`;
}
function img(path, size = "w500") {
  if (!path) return "";
  if (/^https?:\/\//i.test(String(path))) {
    return safeImage(String(path));
  }
  return `${imageBase}/${size}${String(path).startsWith("/") ? "" : "/"}${path}`;
}
function safeImage(url) {
  if (!url || ["null", "undefined"].includes(String(url).toLowerCase())) {
    return "";
  }
  try {
    const parsed = new URL(url, location.origin);
    if (parsed.protocol === "https:" || parsed.origin === location.origin) return parsed.href;
  } catch {}
  return "";
}
function isTV(item) {
  return item?.media_type === "tv" || item?.type === "tv" ||
    item?.first_air_date !== undefined ||
    (item?.name && !item?.title);
}
function itemType(item) {
  return isTV(item) ? "tv" : "movie";
}
function itemName(item) {
  return item?.title || item?.name || item?.original_title ||
    item?.original_name || "Untitled";
}
function itemDate(item) {
  return item?.release_date || item?.first_air_date || item?.year || "";
}
function yearOf(item) {
  return String(itemDate(item)).slice(0, 4) || "Year unknown";
}
function normalizeItem(item, type) {
  return { ...item, media_type: type || itemType(item) };
}

/* ---------- API helpers ---------- */

async function requestJson(url) {
  const response = await fetch(url);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}
function workerUrl(route, params = {}) {
  const url = new URL(`${apiBase}${route}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}
async function apiMoviePopular(page = 1) {
  return requestJson(workerUrl("/api/movies/popular", { page }));
}
async function apiMovieSearch(query, page = 1) {
  return requestJson(workerUrl("/api/movies/search", { query, page }));
}
async function apiMovieDetails(id) {
  return requestJson(workerUrl(`/api/movies/${Number(id)}`));
}
async function apiTVPopular(page = 1) {
  return requestJson(workerUrl("/api/tv/popular", { page }));
}
async function apiTVSearch(query, page = 1) {
  return requestJson(workerUrl("/api/tv/search", { query, page }));
}
async function apiTVDetails(id) {
  return requestJson(workerUrl(`/api/tv/${Number(id)}`));
}
async function apiTVSeason(id, seasonNumber) {
  return requestJson(workerUrl(`/api/tv/${Number(id)}/season/${Number(seasonNumber)}`));
}

async function getMoviePopular(page = 1) {
  try {
    const local = new URL("/api/movies", location.origin);
    local.searchParams.set("page", String(page));
    const data = await requestJson(local.toString());
    if (Array.isArray(data.results)) return data;
  } catch {}
  return apiMoviePopular(page);
}
async function getTVPopular(page = 1) {
  try {
    const local = new URL("/api/tv", location.origin);
    local.searchParams.set("page", String(page));
    const data = await requestJson(local.toString());
    if (Array.isArray(data.results)) return data;
  } catch {}
  return apiTVPopular(page);
}
async function searchMovieAPI(query) {
  try {
    const local = new URL("/api/movies", location.origin);
    local.searchParams.set("q", query);
    const data = await requestJson(local.toString());
    if (Array.isArray(data.results)) return data;
  } catch {}
  return apiMovieSearch(query);
}
async function searchTVAPI(query) {
  try {
    const local = new URL("/api/tv", location.origin);
    local.searchParams.set("q", query);
    const data = await requestJson(local.toString());
    if (Array.isArray(data.results)) return data;
  } catch {}
  return apiTVSearch(query);
}
async function getMovieDetails(id) {
  try {
    const local = await requestJson(`/api/movies/${Number(id)}`);
    if (local?.id) return local;
  } catch {}
  return apiMovieDetails(id);
}
async function getTVDetails(id) {
  try {
    const local = await requestJson(`/api/tv/${Number(id)}`);
    if (local?.id) return local;
  } catch {}
  return apiTVDetails(id);
}

async function getTVSeason(id, seasonNumber) {
  const key = `${id}:${seasonNumber}`;

  if (seasonCache.has(key)) {
    return seasonCache.get(key);
  }

  function hasEpisodes(data) {
    return (
      Array.isArray(data) ||
      Array.isArray(data?.episodes) ||
      Array.isArray(data?.season?.episodes) ||
      Array.isArray(data?.data?.episodes) ||
      Array.isArray(data?.results)
    );
  }

  let data = null;

  // Try the local API first.
  try {
    data = await requestJson(
      `/api/tv/${Number(id)}/season/${Number(seasonNumber)}`
    );
  } catch (error) {
    console.warn("Local TV season request failed:", error.message);
  }

  // If the local API returned no readable episodes,
  // try the Cloudflare Worker instead.
  if (!hasEpisodes(data)) {
    data = await apiTVSeason(id, seasonNumber);
  }

  // Do not cache an empty or invalid response.
  if (!hasEpisodes(data)) {
    throw new Error(
      "The TV season API did not return a readable episodes list."
    );
  }

  seasonCache.set(key, data);
  return data;
}


/* ---------- Cards and rails ---------- */

function card(item) {
  const type = itemType(item);
  const key = mediaKey(type, item.id);
  const element = document.createElement("article");
  element.className = "m-card" + (saved.has(key) ? " saved" : "");

  const poster = document.createElement("div");
  poster.className = "poster";
  const image = document.createElement("img");
  image.loading = "lazy";
  const posterSource = item.poster_path || item.poster;
  const fallbackSource = item.poster_path
    ? img(item.poster_path, "original")
    : "";
  image.src = img(posterSource, "w342") ||
    img(item.backdrop_path, "w300");
  image.alt = `${itemName(item)} poster`;
  image.dataset.fallback = fallbackSource;
  image.onerror = () => {
    if (image.dataset.fallback && image.src !== image.dataset.fallback) {
      image.src = image.dataset.fallback;
      delete image.dataset.fallback;
    } else {
      image.removeAttribute("src");
    }
  };
  poster.append(image);

  const left = document.createElement("span");
  left.className = "pill pill-left";
  left.textContent = saved.has(key) ? "Saved ★" : type === "tv" ? "TV SERIES" : "MOVIE";

  const right = document.createElement("span");
  right.className = "pill pill-right";
  right.textContent = `★ ${Number(item.vote_average || 0).toFixed(1)}`;
  poster.append(left, right);

  const meta = document.createElement("div");
  meta.className = "meta";
  const title = document.createElement("p");
  title.className = "title";
  title.textContent = itemName(item);
  const subtitle = document.createElement("p");
  subtitle.className = "sub";
  subtitle.textContent = `${yearOf(item)} • ${type === "tv" ? "TV Series" : "Film"}`;
  meta.append(title, subtitle);

  const openButton = document.createElement("button");
  openButton.className = "overlay";
  openButton.type = "button";
  openButton.setAttribute("aria-label", `View ${itemName(item)} details`);
  openButton.addEventListener("click", () => openDetail(item.id, type));

  element.append(poster, meta, openButton);
  return element;
}
function fillRail(selector, items) {
  const rail = $(selector);
  if (!rail) return;
  rail.replaceChildren();
  items.forEach(item => rail.append(card(item)));
}
function showRailMessage(selector, message) {
  const rail = $(selector);
  rail.replaceChildren();
  const el = document.createElement("div");
  el.className = "empty";
  el.textContent = message;
  rail.append(el);
}
function categorize(items) {
  const genre = ids => items.filter(item =>
    (item.genre_ids || []).some(id => ids.includes(id)));
  return {
    trending: items.slice(0, 18),
    popular: items.slice(0, 19),
    action: genre([28, 12, 10759]).slice(0, 17),
    thriller: genre([53, 80, 9648, 80]).slice(0, 18),
    comedy: genre([35, 16, 10751]).slice(0, 20),
    scifi: genre([878, 14, 10765]).slice(0, 18)
  };
}

/* ---------- Hero and catalog ---------- */

function renderHero(item) {
  if (!item) return;
  currentHero = item;
  const type = itemType(item);
  hero.title.textContent = itemName(item);
  hero.overview.textContent = item.overview || "No overview available.";
  hero.year.textContent = yearOf(item);
  hero.rate.textContent = `★ ${Number(item.vote_average || 0).toFixed(1)}`;
  hero.kind.textContent = type === "tv" ? "FEATURED TV SERIES" : "FEATURED FILM";

  const background = img(item.backdrop_path || item.poster_path || item.poster, "w1280") ||
    safeImage(item.poster);
  if (background) {
    hero.img.src = background;
    hero.img.dataset.fallback =
      img(item.backdrop_path || item.poster_path, "original");
    hero.img.onerror = () => {
      if (hero.img.dataset.fallback &&
          hero.img.src !== hero.img.dataset.fallback) {
        hero.img.src = hero.img.dataset.fallback;
        delete hero.img.dataset.fallback;
      } else {
        hero.img.removeAttribute("src");
      }
    };
    hero.img.alt = itemName(item);
  } else {
    hero.img.removeAttribute("src");
  }

  hero.play.textContent = type === "tv" ? "View Series" : "View Details";
  hero.play.onclick = () => openDetail(item.id, type);
  hero.details.onclick = () => openDetail(item.id, type);
  hero.save.onclick = () => toggleSave(item.id, type);
  updateHeroSave(item.id, type);
}
function updateHeroSave(id, type) {
  const exists = saved.has(mediaKey(type, id));
  hero.save.textContent = exists ? "★ Saved" : "♡ Add to My List";
  hero.save.className = exists ? "btn btn-accent saved" : "btn btn-ghost";
}
function renderContinue() {
  const section = $("#sec-continue");
  if (!historyList.length) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  const rail = $("#rail-continue");
  rail.replaceChildren();
  historyList.forEach(entry => rail.append(card(entry)));
}
function renderCategories(items) {
  const categories = categorize(items);
  fillRail("#rail-trending", categories.trending);
  fillRail("#rail-popular", categories.popular);
  fillRail("#rail-action", categories.action);
  fillRail("#rail-thriller", categories.thriller);
  fillRail("#rail-comedy", categories.comedy);
  fillRail("#rail-scifi", categories.scifi);
}
function showCatalogSections(show) {
  [
    "#section-trending", "#section-popular", "#section-action",
    "#section-thriller", "#section-comedy", "#section-scifi"
  ].forEach(selector => $(selector).hidden = !show);
}
function setBrowseMode(mode) {
  browseMode = mode;
  document.querySelectorAll("[data-mode]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  });
  $("#title-trending").textContent = mode === "tv" ? "Popular TV Series" :
    mode === "movie" ? "Popular Movies" : "Trending Now";
  $("#title-popular").textContent = mode === "tv" ? "TV Series to Explore" :
    mode === "movie" ? "Popular Movies" : "Popular Titles";
}

async function loadCatalog(append = false) {
  const modes = browseMode === "all" ? ["movie", "tv"] : [browseMode];
  const page = append ? currentPage + 1 : 1;

  $("#status").textContent = browseMode === "all"
    ? "Loading movies and TV series…"
    : `Loading ${browseMode === "tv" ? "TV series" : "movies"}…`;

  $("#load-more").disabled = true;

  try {
    const outcomes = await Promise.allSettled(
      modes.map(mode =>
        mode === "tv" ? getTVPopular(page) : getMoviePopular(page)
      )
    );

    const successful = outcomes
      .map((outcome, index) => ({ mode: modes[index], outcome }))
      .filter(entry => entry.outcome.status === "fulfilled");

    if (!successful.length) {
      throw new Error("Both movie and TV catalog requests failed.");
    }

    const failedModes = outcomes
      .map((outcome, index) =>
        outcome.status === "rejected" ? modes[index] : null
      )
      .filter(Boolean);

    for (const entry of successful) {
      const mode = entry.mode;
      const data = entry.outcome.value;
      const items = (Array.isArray(data.results) ? data.results : [])
        .filter(item => item && item.id)
        .map(item => normalizeItem(item, mode));

      const existing = mode === "tv" ? allTV : allMovies;
      let combined;

      if (append) {
        const ids = new Set(existing.map(item => Number(item.id)));
        combined = [
          ...existing,
          ...items.filter(item => !ids.has(Number(item.id)))
        ];
      } else {
        combined = items;
      }

      if (mode === "tv") allTV = combined;
      else allMovies = combined;

      if (browseMode !== "all" && mode === browseMode) {
        currentPage = Number(data.page || page);
        totalPages = Number(data.total_pages || 1);
      }
    }

    let displayItems;

    if (browseMode === "all") {
      displayItems = [...allMovies, ...allTV];
      displayItems.sort((a, b) =>
        Number(b.popularity || b.vote_average || 0) -
        Number(a.popularity || a.vote_average || 0)
      );
    } else {
      displayItems = browseMode === "tv" ? allTV : allMovies;
    }

    renderCategories(displayItems);
    renderMemberSuggestions(displayItems);

    if (!append && displayItems.length) {
      renderHero(displayItems[0]);
    }

    renderContinue();

    const label = browseMode === "all"
      ? "titles"
      : browseMode === "tv" ? "TV series" : "movies";

    $("#status").textContent = failedModes.length
      ? `Loaded available results. Could not load: ${failedModes.join(", ")}.`
      : `${displayItems.length} ${label}`;

    $("#load-more").hidden =
      browseMode === "all" || currentPage >= totalPages;

  } catch (error) {
    $("#status").textContent = `Could not load catalog: ${error.message}`;
  } finally {
    $("#load-more").disabled = false;
  }
}

function renderMemberSuggestions(items) {
  const rail = document.getElementById("member-home-suggestions");
  if (!rail) return;

  rail.replaceChildren();
  items.slice(0, 6).forEach(item => rail.append(card(item)));
}

async function runSearch(query) {
  const mode = browseMode;
  $("#status").textContent = "Searching…";
  $("#load-more").hidden = true;

  try {
    let results = [];
    if (mode === "movie") {
      const data = await searchMovieAPI(query);
      results = (data.results || []).map(item => normalizeItem(item, "movie"));
    } else if (mode === "tv") {
      const data = await searchTVAPI(query);
      results = (data.results || []).map(item => normalizeItem(item, "tv"));
    } else {
      const outcomes = await Promise.allSettled([
        searchMovieAPI(query), searchTVAPI(query)
      ]);
      const movieData = outcomes[0].status === "fulfilled" ? outcomes[0].value : {results:[]};
      const tvData = outcomes[1].status === "fulfilled" ? outcomes[1].value : {results:[]};
      results = [
        ...(movieData.results || []).map(item => normalizeItem(item, "movie")),
        ...(tvData.results || []).map(item => normalizeItem(item, "tv"))
      ].sort((a,b) => Number(b.popularity || b.vote_average || 0) -
                      Number(a.popularity || a.vote_average || 0));
      if (!outcomes.some(result => result.status === "fulfilled")) {
        throw new Error("Movie and TV search endpoints are unavailable.");
      }
    }

    results = results.filter(item => item && item.id);
    if (browseMode === "tv") allTV = results;
    else if (browseMode === "movie") allMovies = results;
    else {
      allMovies = results.filter(item => itemType(item) === "movie");
      allTV = results.filter(item => itemType(item) === "tv");
    }

    showCatalogSections(true);
    if (results.length) {
      renderCategories(results);
      renderHero(results[0]);
      $("#status").textContent = `${results.length} results for "${query}"`;
    } else {
      [
        "#rail-trending","#rail-popular","#rail-action","#rail-thriller",
        "#rail-comedy","#rail-scifi"
      ].forEach(selector => showRailMessage(selector, `No results found for "${query}".`));
      $("#status").textContent = `No results found for "${query}".`;
    }
  } catch (error) {
    $("#status").textContent = `Search failed: ${error.message}`;
  }
}

/* ---------- Detail page ---------- */

function setDetailLoading(type) {
  $("#d-kind").textContent = type === "tv" ? "TV SERIES" : "MOVIE";
  $("#d-title").textContent = "Loading…";
  $("#d-overview").textContent = `Loading ${type === "tv" ? "series" : "movie"} information…`;
  $("#d-genres").replaceChildren();
  $("#season-select").replaceChildren();
$("#episode-select").replaceChildren();
$("#episode-details").hidden = true;
$("#episode-status").textContent = "";
  $("#cast-rail").replaceChildren();
  $("#more-rail").replaceChildren();
  $("#seasons-section").hidden = true;
  $("#d-watch").hidden = type === "tv";
}
async function openDetail(id, type = "movie") {
  const mediaType = type === "tv" ? "tv" : "movie";
  const mediaId = Number(id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) return;

  const version = ++requestVersion;
  stopPlayer();
  currentDetail = null;
  currentType = mediaType;

  $("#catalog-wrap").hidden = true;
  $("#hero").hidden = true;
  $("#detail-page").hidden = false;
  window.scrollTo({top:0,behavior:"smooth"});
  setDetailLoading(mediaType);

  try {
    const details = mediaType === "tv"
      ? await getTVDetails(mediaId)
      : await getMovieDetails(mediaId);
    if (version !== requestVersion) return;

    currentDetail = normalizeItem(details, mediaType);
    const title = itemName(details);
    $("#d-title").textContent = title;
    $("#d-tagline").textContent = details.tagline ? `"${details.tagline}"` : "";
    $("#d-year").textContent = yearOf(details);
    $("#d-rating").textContent = `★ ${Number(details.vote_average || 0).toFixed(1)}`;
    $("#d-runtime").textContent = mediaType === "tv"
      ? `${details.number_of_seasons || details.seasons?.length || "?"} season(s)`
      : details.runtime ? `${Math.floor(details.runtime / 60)}h ${details.runtime % 60}m`
      : "Runtime unavailable";
    $("#d-overview").textContent = details.overview || "No overview available.";

    const backdrop = img(details.backdrop_path || details.poster_path, "w1280");
    if (backdrop) $("#d-backdrop").src = backdrop;
    else $("#d-backdrop").removeAttribute("src");

    const genres = $("#d-genres");
    genres.replaceChildren();
    (details.genres || []).forEach(genre => {
      const span = document.createElement("span");
      span.textContent = genre.name || genre;
      genres.append(span);
    });

    $("#d-watch").hidden = mediaType === "tv";
   $("#d-watch").textContent = "▶ Watch Now";
    $("#d-watch").onclick = () => startMoviePlayback(mediaId);
    $("#d-save").onclick = () => toggleSave(mediaId, mediaType);
    updateDetailSave(mediaId, mediaType);

    $("#d-trailer").onclick = () => {
      const query = encodeURIComponent(`${title} official trailer`);
      window.open(`https://www.youtube.com/results?search_query=${query}`,
        "_blank","noopener,noreferrer");
    };
    $("#d-share").onclick = () => shareCurrent(title, details.overview, mediaId, mediaType);

    const castMessage = document.createElement("p");
    castMessage.className = "note";
    castMessage.textContent = "Cast information is not available from the current API.";
    $("#cast-rail").replaceChildren(castMessage);
    $("#cast-count").textContent = "Unavailable";

    const recommendations = (mediaType === "tv" ? allTV : allMovies)
      .filter(item => Number(item.id) !== mediaId).slice(0, 18);
    fillRail("#more-rail", recommendations);

    addToHistory(currentDetail);
    if (mediaType === "tv") {
      await renderSeasons(details, version);
    }

    const url = new URL(location.href);
    url.searchParams.set("watch", String(mediaId));
    url.searchParams.set("type", mediaType);
    history.pushState({view:"detail",id:mediaId,type:mediaType},"",url);
  } catch (error) {
    if (version !== requestVersion) return;
    $("#d-title").textContent = "Unable to load details";
    $("#d-overview").textContent =
      `${error.message}\n\nIf this is a TV series, confirm that the Cloudflare Worker supports the /api/tv routes.`;
  }
}

async function renderSeasons(details, version) {
  const section = $("#seasons-section");
  const seasonSelect = $("#season-select");
  const episodeSelect = $("#episode-select");
  const status = $("#episode-status");
  const preview = $("#episode-details");

  section.hidden = false;
  seasonSelect.replaceChildren();
  episodeSelect.replaceChildren();
  preview.hidden = true;
  episodeSelect.disabled = true;
  status.textContent = "";

  // Prevent an older season request from replacing newer selections.
  let loadSequence = 0;
  let loadedEpisodes = [];
  let selectedSeason = null;

  const seasonPlaceholder = document.createElement("option");
  seasonPlaceholder.value = "";
  seasonPlaceholder.textContent = "Select a season";
  seasonSelect.append(seasonPlaceholder);

  const seasons = (details.seasons || [])
    .filter(season => Number(season.season_number) >= 0);

  if (!seasons.length) {
    status.textContent = "No seasons are available for this series.";
    return;
  }

  seasons.forEach(season => {
    const option = document.createElement("option");
    option.value = String(season.season_number);
    option.textContent =
      season.name || `Season ${season.season_number}`;
    seasonSelect.append(option);
  });

  function resetEpisodeSelect(message = "Select a season first") {
    episodeSelect.replaceChildren();
    const option = document.createElement("option");
    option.value = "";
    option.textContent = message;
    episodeSelect.append(option);
    episodeSelect.disabled = true;
    preview.hidden = true;
  }

  function showEpisode(episodeNumber) {
    const episode = loadedEpisodes.find(
      item => Number(item.episode_number) === Number(episodeNumber)
    );

    if (!episode || !selectedSeason) {
      preview.hidden = true;
      return;
    }

    $("#selected-episode-title").textContent =
      episode.name || `Episode ${episode.episode_number}`;

    $("#selected-episode-meta").textContent =
      `Season ${selectedSeason.season_number} · Episode ${episode.episode_number}`;

    $("#selected-episode-overview").textContent =
      episode.overview || "Episode description unavailable.";

    const image = $("#selected-episode-image");
    const imageUrl = img(episode.still_path, "w300");

    if (imageUrl) {
      image.src = imageUrl;
    } else {
      image.removeAttribute("src");
    }

    image.onerror = () => image.removeAttribute("src");
    preview.hidden = false;

    $("#play-selected-episode").onclick = () => {
      // Only this explicit button starts playback.
      startTVPlayback(
        details.id,
        selectedSeason.season_number,
        episode.episode_number,
        itemName(details),
        episode.name || `Episode ${episode.episode_number}`
      );
    };
  }

  async function loadSeason(seasonNumber) {
    const sequence = ++loadSequence;

    selectedSeason = seasons.find(
      season => Number(season.season_number) === Number(seasonNumber)
    );

    loadedEpisodes = [];
    resetEpisodeSelect("Loading episodes…");
    status.textContent = "Loading episodes…";

    if (!selectedSeason) {
      status.textContent = "Please select a valid season.";
      return;
    }

    try {
      const data = await getTVSeason(details.id, seasonNumber);

      // Ignore stale responses if the user changed season or series.
      if (sequence !== loadSequence || version !== requestVersion ||
          currentType !== "tv") {
        return;
      }

     
      loadedEpisodes = Array.isArray(data)
        ? data
        : Array.isArray(data?.episodes)
          ? data.episodes
          : Array.isArray(data?.season?.episodes)
            ? data.season.episodes
            : Array.isArray(data?.data?.episodes)
              ? data.data.episodes
              : Array.isArray(data?.results)
                ? data.results
                : [];

      resetEpisodeSelect(
        loadedEpisodes.length
          ? "Select an episode"
          : "No episodes available"
      );

      loadedEpisodes.forEach(episode => {
        const option = document.createElement("option");
        option.value = String(episode.episode_number);
        option.textContent =
          `Episode ${episode.episode_number}: ${episode.name || "Untitled"}`;
        episodeSelect.append(option);
      });

      
      episodeSelect.disabled = loadedEpisodes.length === 0;

      if (loadedEpisodes.length) {
        status.textContent =
          `${loadedEpisodes.length} episodes available. Select an episode to see its details.`;
      } else {
        status.textContent =
          `No readable episodes returned. Response fields: ${
            data && typeof data === "object"
              ? Object.keys(data).join(", ") || "(none)"
              : typeof data
          }. Check the Worker season endpoint.`;

        console.error("Unexpected TV season API response:", data);
      }

  } catch (error) {
  if (
    sequence !== loadSequence ||
    version !== requestVersion ||
    currentType !== "tv"
  ) {
    return;
  }

  resetEpisodeSelect("Could not load episodes");
  status.textContent = `Could not load episodes: ${error.message}`;
}
  }

  seasonSelect.onchange = () => {
    if (seasonSelect.value === "") {
      ++loadSequence;
      selectedSeason = null;
      loadedEpisodes = [];
      resetEpisodeSelect();
      status.textContent = "Select a season to load its episodes.";
      return;
    }

    loadSeason(Number(seasonSelect.value));
  };

  episodeSelect.onchange = () => {
    if (episodeSelect.value === "") {
      preview.hidden = true;
      return;
    }

    showEpisode(Number(episodeSelect.value));
  };

  // Start with Season 1 when available; otherwise use the first listed season.
  const firstSeason = seasons.find(
    season => Number(season.season_number) === 1
  ) || seasons[0];

  seasonSelect.value = String(firstSeason.season_number);
  await loadSeason(firstSeason.season_number);
}

function makeEpisodeCard(series, season, episode) {
  const row = document.createElement("article");
  row.className = "episode";
  const thumbnail = document.createElement("img");
  thumbnail.className = "episode-thumb";
  thumbnail.loading = "lazy";
  thumbnail.alt = "";
  thumbnail.src = img(episode.still_path, "w300") ||
    img(episode.still_path, "w185");
  thumbnail.onerror = () => thumbnail.removeAttribute("src");

  const body = document.createElement("div");
  const meta = document.createElement("div");
  meta.className = "episode-meta";
  meta.textContent = `S${String(season.season_number).padStart(2,"0")} · E${String(episode.episode_number).padStart(2,"0")}`;

  const heading = document.createElement("h4");
  heading.textContent = episode.name || `Episode ${episode.episode_number}`;

  const description = document.createElement("p");
  description.textContent = episode.overview || "Episode description unavailable.";

  const play = document.createElement("button");
  play.className = "btn btn-primary";
  play.type = "button";
  play.textContent = "▶ Play Episode";
  play.addEventListener("click", () => {
    startTVPlayback(series.id, season.season_number, episode.episode_number,
      itemName(series), episode.name || `Episode ${episode.episode_number}`);
  });

  body.append(meta,heading,description,play);
  row.append(thumbnail,body);
  return row;
}

/* ---------- Playback ---------- */

async function requireVerifiedPlaybackAccount() {
  const token = localStorage.getItem("acumenfx_session");

  if (!token) {
    openPlayerMessage(
      "Sign in to your verified AcumenFx account before playback."
    );
    return false;
  }

  try {
    const result = await accountRequest("/api/me", null, token);
    const user = result.user;

    if (!user || user.email_verified !== true) {
      openPlayerMessage(
        "Your email address is not verified. Verify your email before playback."
      );
      return false;
    }

    return true;
  } catch (error) {
    if (error.status === 401) {
      localStorage.removeItem("acumenfx_session");
    }
    openPlayerMessage(
      error.status === 401
        ? "Could not verify your account. Sign in again before playback."
        : "Account verification is temporarily unavailable. Please try again."
    );
    return false;
  }
}

function showPlayerMessage(message) {
  const element = document.createElement("p");
  element.className = "player-message";
  element.textContent = message;
  $("#player").replaceChildren(element);
}
function stopPlayer() {
  const player = $("#player");
  if (player) player.replaceChildren();
  $("#player-wrap").hidden = true;
  $("#close-player").hidden = true;
  currentPlayback = null;
}
function setPlayerButtons() {
  $("#player-vidsrc").setAttribute("aria-pressed",String(activePlayer === "vidsrc"));
  $("#player-embed-su")?.setAttribute(
    "aria-pressed",
    String(activePlayer === "embedSu")
  );
}
async function startMoviePlayback(id, providerKey = activePlayer) {
  if (!await requireVerifiedPlaybackAccount()) return;

  const provider = PLAYER_CONFIG[providerKey];
  if (!provider || typeof provider.movieUrl !== "function" || !provider.movieUrl(id)) {
    openPlayerMessage("This movie player is not configured.");
    return;
  }
  mountPlayer(provider.movieUrl(id, providerKey), provider.name,
    `${itemName(currentDetail || {})} · Movie`, {type:"movie",id});
}
async function startTVPlayback(
  id,
  season,
  episode,
  seriesTitle,
  episodeTitle,
  providerKey = activePlayer
) {
  if (!await requireVerifiedPlaybackAccount()) return;

  const provider = PLAYER_CONFIG[providerKey];
  if (!provider || typeof provider.tvUrl !== "function" || !provider.tvUrl(id,season,episode)) {
    openPlayerMessage("This TV player is not configured.");
    return;
  }
  const url = provider.tvUrl(id,season,episode);
  mountPlayer(url, provider.name,
    `${seriesTitle} · S${String(season).padStart(2,"0")} E${String(episode).padStart(2,"0")} · ${episodeTitle}`,
    {type:"tv",id,season,episode});
}
function openPlayerMessage(message) {
  $("#player-wrap").hidden = false;
  $("#close-player").hidden = false;
  $("#player-title").textContent = "Player unavailable";
  showPlayerMessage(message);
  $("#player-wrap").scrollIntoView({behavior:"smooth",block:"start"});
}
function mountPlayer(url, providerName, title, playback) {
  activePlayer = activePlayer || "vidsrc";
  setPlayerButtons();
  currentPlayback = playback;

  $("#player-wrap").hidden = false;
  $("#close-player").hidden = false;
  $("#player-title").textContent = `${providerName}: ${title}`;
  $("#player-note").textContent = "";

  const frame = document.createElement("iframe");
  frame.src = url;
  frame.title = title;
 frame.allow = "autoplay; fullscreen; picture-in-picture";
  frame.allowFullscreen = true;
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  frame.loading = "eager";
  frame.setAttribute("allowfullscreen","");
  $("#player").replaceChildren(frame);

  $("#player-wrap").scrollIntoView({behavior:"smooth",block:"start"});
}
async function replayCurrent(providerKey) {
  if (!currentPlayback) return;
  activePlayer = providerKey;
  const p = currentPlayback;
  if (p.type === "tv") {
    await startTVPlayback(p.id,p.season,p.episode,
      itemName(currentDetail || {}),`Episode ${p.episode}`,providerKey);
  } else {
    await startMoviePlayback(p.id,providerKey);
  }
}
$("#player-vidsrc").addEventListener("click", () => replayCurrent("vidsrc"));
$("#player-embed-su")?.addEventListener(
  "click",
  () => replayCurrent("embedSu")
);
$("#close-player").addEventListener("click", stopPlayer);
$("#player-fullscreen").addEventListener("click", async () => {
  const player = $("#player");
  const frame = player.querySelector("iframe,video");
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (frame?.requestFullscreen) await frame.requestFullscreen();
    else if (player.requestFullscreen) await player.requestFullscreen();
  } catch (error) {
    $("#player-note").textContent = "Fullscreen could not be opened in this browser.";
  }
});

/* ---------- Watchlist and history ---------- */

function toggleSave(id, type = currentType) {
  if (!localStorage.getItem("acumenfx_session")) {
    openAccountPage("signin");
    return;
  }

  const key = mediaKey(type,id);
  const item = (type === "tv" ? allTV : allMovies)
    .find(entry => Number(entry.id) === Number(id)) ||
    saved.get(key) ||
    (Number(currentDetail?.id) === Number(id) ? currentDetail : null) ||
    (currentHero && Number(currentHero.id) === Number(id) ? currentHero : null);

  if (!item) return;
  if (saved.has(key)) saved.delete(key);
  else saved.set(key, normalizeItem(item,type));
  persistSaved();

  if (currentDetail && Number(currentDetail.id) === Number(id) && currentType === type) {
    updateDetailSave(id,type);
  }
  if (currentHero && Number(currentHero.id) === Number(id) && itemType(currentHero) === type) {
    updateHeroSave(id,type);
  }
  refreshSavedCards();
}
function refreshSavedCards() {
  if (browseMode === "tv") renderCategories(allTV);
  else if (browseMode === "movie") renderCategories(allMovies);
  else renderCategories([...allMovies,...allTV]);
  renderContinue();
}
function updateDetailSave(id,type) {
  const button = $("#d-save");
  const exists = saved.has(mediaKey(type,id));
  button.textContent = exists ? "★ Added to My List" : "♡ Add to My List";
  button.className = exists ? "btn btn-accent saved" : "btn btn-ghost";
}
function addToHistory(item) {
  if (!localStorage.getItem("acumenfx_session")) return;

  const entry = {
    ...item,
    media_type: itemType(item),
    id:Number(item.id),
    title:itemName(item),
    poster_path:item.poster_path || item.poster,
    vote_average:item.vote_average || 0
  };
  const key = mediaKey(entry.media_type,entry.id);
  historyList = [entry,...historyList.filter(x =>
    mediaKey(itemType(x),x.id) !== key)].slice(0,30);
  persistHistory();
  renderContinue();
}
function showMyList() {
  goHome(false);
  $("#hero").hidden = true;
  showCatalogSections(true);
  const items = [...saved.values()];
  fillRail("#rail-trending",items);
  ["#rail-action","#rail-thriller","#rail-comedy","#rail-scifi"].forEach(s => $(s).replaceChildren());
  if (!items.length) showRailMessage("#rail-popular","My List is empty. Save a movie or TV series to add it here.");
  else fillRail("#rail-popular",items);
  $("#status").textContent = `${items.length} saved titles`;
  $("#load-more").hidden = true;
}
async function shareCurrent(title, overview, id, type) {
  const url = new URL(location.href);
  url.searchParams.set("watch",String(id));
  url.searchParams.set("type",type);
  try {
    if (navigator.share) {
      await navigator.share({title,text:overview || "",url:url.href});
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(url.href);
      alert("Link copied.");
    } else {
      prompt("Copy this link:",url.href);
    }
  } catch (error) {
    if (error.name !== "AbortError") console.warn("Sharing failed",error);
  }
}

/* ---------- Navigation ---------- */

function goHome(showDashboard = true) {
  requestVersion++;
  stopPlayer();
  currentDetail = null;
  const main = document.querySelector("main");
  const homeSections = new Set(["member-home-page", "hero", "catalog-wrap"]);

  if (main) {
    Array.from(main.children).forEach(section => {
      section.hidden = !homeSections.has(section.id);
    });
  }

  $("#detail-page").hidden = true;
  $("#member-home-page").hidden = !showDashboard;
  $("#catalog-wrap").hidden = false;
  $("#hero").hidden = false;
  const url = new URL(location.href);
  if (url.searchParams.has("watch")) {
    url.searchParams.delete("watch");
    url.searchParams.delete("type");
    history.replaceState({view:"home"},"",url.pathname + url.search);
  }
  window.scrollTo({top:0,behavior:"smooth"});
}
function activateNav(name) {
  document.querySelectorAll(".bottom button").forEach(button => {
    button.removeAttribute("aria-current");
  });
  const active = document.querySelector(`[data-nav="${name}"]`);
  if (active) active.setAttribute("aria-current","page");
}
document.querySelectorAll("[data-mode]").forEach(button => {
  button.addEventListener("click", async () => {
    setBrowseMode(button.dataset.mode);
    searchActive = Boolean($("#q").value.trim());
    if (searchActive) await runSearch($("#q").value.trim());
    else await loadCatalog(false);
  });
});

document.addEventListener("click", event => {
  const nav = event.target.closest("[data-nav]");
  if (nav) {
    activateNav(nav.dataset.nav);
    switch (nav.dataset.nav) {
      case "home":
        setBrowseMode("all"); goHome(); loadCatalog(false); break;
      case "movies":
        setBrowseMode("movie"); goHome(false); loadCatalog(false); break;
      case "tv":
        setBrowseMode("tv"); goHome(false); loadCatalog(false); break;
      case "mylist":
        showMyList(); break;
      case "football":
        openFootballPage();
        break;
      case "profile":
        openProfilePage();
        break;
      case "signin":
        openAccountPage("signin");
        break;
      case "signup":
        openAccountPage("signup");
        break;
    }
    return;
  }
  if (event.target.closest("#go-home")) {
    event.preventDefault();
    activateNav("home");
    setBrowseMode("all");
    goHome();
    loadCatalog(false);
  }
  if (event.target.closest("#btn-mylist")) {
    activateNav("mylist");
    showMyList();
  }
});
$("#clear-history").addEventListener("click", () => {
  historyList = [];
  persistHistory();
  $("#sec-continue").hidden = true;
});

/* ---------- Search and live suggestions ---------- */

let suggestionTimer = null;
let suggestionRequest = 0;

function hideSuggestions() {
  $("#search-suggestions").hidden = true;
  $("#search-suggestions").replaceChildren();
}

function showSuggestionMessage(message) {
  const box = $("#search-suggestions");
  const row = document.createElement("div");
  row.className = "search-suggestion-message";
  row.textContent = message;
  box.replaceChildren(row);
  box.hidden = false;
}

function renderSuggestions(items) {
  const box = $("#search-suggestions");
  box.replaceChildren();

  if (!items.length) {
    showSuggestionMessage("No matching movies or TV series found.");
    return;
  }

  items.slice(0, 8).forEach(item => {
    const type = itemType(item);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "search-suggestion";

    const poster = document.createElement("img");
    poster.alt = "";
    poster.loading = "lazy";
    poster.src = img(item.poster_path || item.poster, "w185");
    poster.onerror = () => poster.removeAttribute("src");

    const info = document.createElement("span");
    info.className = "search-suggestion-info";

    const title = document.createElement("span");
    title.className = "search-suggestion-title";
    title.textContent = itemName(item);

    const meta = document.createElement("span");
    meta.className = "search-suggestion-meta";
    meta.textContent =
      `${type === "tv" ? "TV Series" : "Movie"} · ${yearOf(item)}`;

    info.append(title, meta);
    button.append(poster, info);

    button.addEventListener("click", () => {
      $("#q").value = itemName(item);
      hideSuggestions();
      searchActive = false;
      openDetail(item.id, type);
    });

    box.append(button);
  });

  box.hidden = false;
}

async function loadSuggestions(query) {
  const requestId = ++suggestionRequest;
  const mode = browseMode;

  if (query.length < 2) {
    hideSuggestions();
    return;
  }

  showSuggestionMessage("Finding matches…");

  try {
    let results = [];

    if (mode === "movie") {
      const data = await searchMovieAPI(query);
      results = (data.results || [])
        .map(item => normalizeItem(item, "movie"));
    } else if (mode === "tv") {
      const data = await searchTVAPI(query);
      results = (data.results || [])
        .map(item => normalizeItem(item, "tv"));
    } else {
      const outcomes = await Promise.allSettled([
        searchMovieAPI(query),
        searchTVAPI(query)
      ]);

      if (outcomes.every(result => result.status === "rejected")) {
        throw new Error("Search services are unavailable.");
      }

      const movies = outcomes[0].status === "fulfilled"
        ? outcomes[0].value.results || []
        : [];

      const shows = outcomes[1].status === "fulfilled"
        ? outcomes[1].value.results || []
        : [];

      results = [
        ...movies.map(item => normalizeItem(item, "movie")),
        ...shows.map(item => normalizeItem(item, "tv"))
      ];
    }

    // Ignore older results if the user has typed something newer.
    if (
      requestId !== suggestionRequest ||
      $("#q").value.trim() !== query ||
      browseMode !== mode
    ) {
      return;
    }

    results = results
      .filter(item => item && item.id)
      .sort((a, b) =>
        Number(b.popularity || b.vote_average || 0) -
        Number(a.popularity || a.vote_average || 0)
      );

    renderSuggestions(results);
  } catch (error) {
    if (
      requestId !== suggestionRequest ||
      $("#q").value.trim() !== query
    ) {
      return;
    }

    showSuggestionMessage("Suggestions are temporarily unavailable.");
    console.warn("Search suggestions failed:", error);
  }
}

$("#q").addEventListener("input", event => {
  const query = event.target.value.trim();

  clearTimeout(searchTimer);
  clearTimeout(suggestionTimer);

  if (!query) {
    searchActive = false;
    hideSuggestions();
    loadCatalog(false);
    return;
  }

  searchActive = true;

  // Show matching titles while the user types.
  suggestionTimer = setTimeout(() => {
    loadSuggestions(query);
  }, 250);

  // Keep full search results in the catalog as well.
  searchTimer = setTimeout(() => {
    hideSuggestions();
    runSearch(query);
  }, 700);
});

$("#q").addEventListener("keydown", event => {
  if (event.key === "Escape") {
    hideSuggestions();
    return;
  }

  if (event.key === "Enter") {
    event.preventDefault();

    clearTimeout(suggestionTimer);
    clearTimeout(searchTimer);

    const query = $("#q").value.trim();

    if (query) {
      hideSuggestions();
      searchActive = true;
      runSearch(query);
    }
  }
});

document.addEventListener("click", event => {
  if (!event.target.closest(".search")) {
    hideSuggestions();
  }
});

$("#load-more").addEventListener("click", () => {
  if (!searchActive) loadCatalog(true);
});

/* ---------- Browser navigation ---------- */

window.addEventListener("popstate", () => {
  const url = new URL(location.href);
  const id = url.searchParams.get("watch");
  const type = url.searchParams.get("type") === "tv" ? "tv" : "movie";
  if (id) openDetail(id,type);
  else {
    activateNav("home");
    goHome();
    loadCatalog(false);
  }
});

/* ---------- Startup ---------- */

updateCounts();
setBrowseMode("all");
loadCatalog(false);

const initialUrl = new URL(location.href);
const initialId = initialUrl.searchParams.get("watch");
const initialType = initialUrl.searchParams.get("type") === "tv" ? "tv" : "movie";
if (initialId) openDetail(initialId,initialType);

function openAccountPage(page) {
  const main = document.querySelector("main");
  const accountPage = document.getElementById(page + "-page");

  if (!main || !accountPage) {
    console.error("Account page could not be found:", page);
    return;
  }

  Array.from(main.children).forEach(section => {
    section.hidden = section !== accountPage;
  });

  accountPage.hidden = false;
  activateNav(page === "profile" ? "profile" :
    page === "signup" ? "signup" : "signin");
  window.scrollTo({ top: 0, behavior: "smooth" });
}
let footballInitialized = false;

  function openFootballPage() {
  const main = document.querySelector("main");
  const footballPage = document.getElementById("football-page");

  if (!main || !footballPage) {
    console.error("Football page could not be found.");
    return;
  }

  Array.from(main.children).forEach((section) => {
    section.hidden = section !== footballPage;
  });

  footballPage.hidden = false;

  const fixtures = document.getElementById("football-fixtures");
  const detail = document.getElementById("football-match-detail");

  if (fixtures) fixtures.hidden = false;
  if (detail) detail.hidden = true;

  window.scrollTo({ top: 0, behavior: "smooth" });

  footballInitialized = true;
  loadFootballMatches();
}

let footballFilter = "all";
function getFootballMatchStatus(match) {
  const now = Date.now();

  if (!match?.kickoff || !match?.endTime) return "unknown";

  const kickoff = new Date(
    String(match.kickoff).replace(" ", "T") + "+07:00"
  ).getTime();
  const endTime = new Date(
    String(match.endTime).replace(" ", "T") + "+07:00"
  ).getTime();

  if (!Number.isFinite(kickoff) || !Number.isFinite(endTime)) {
    return "unknown";
  }

  if (now < kickoff) return "upcoming";
  if (now >= endTime) return "finished";

  return "live";
}
async function loadFootballMatches() {
  const status = document.getElementById("football-status");
  const fixtures = document.getElementById("football-fixtures");

  if (!status || !fixtures) return;

  status.textContent = "Loading football matches...";
  const retryButton = document.getElementById("football-retry");
  if (retryButton) retryButton.hidden = true;
  fixtures.innerHTML = '<div class="empty">Loading matches...</div>';

  try {
    
        const response = await fetch("https://api.esportex.site/api/streams");

    if (!response.ok) {
      throw new Error("Could not load football streams. Please try again.");
    }

    const data = await response.json();

        const matches = data.football || [];
    window.footballMatches = matches;

    if (!matches.length) {
  status.textContent = "No football streams available.";
  fixtures.innerHTML = '<div class="empty">No football streams available right now.</div>';
  return;
}

status.textContent = "";

const filteredMatches = matches.filter((match) => {
  return footballFilter === "all" ||
    getFootballMatchStatus(match) === footballFilter;
});

fixtures.innerHTML = filteredMatches.map((match) => {
  const title = escapeFootballText(match.tag || "Football stream");
  const league = escapeFootballText(match.league || "Football");
  const poster = footballPosterUrl(match.poster);
  const escapedPoster = escapeFootballText(poster);
  const kickoff = escapeFootballText(
    match.kickoff ? "Kickoff (UTC+7): " + match.kickoff : "Kickoff time unavailable"
  );

  const servers = Array.isArray(match.iframes) ? match.iframes : [];
  const matchIndex = matches.indexOf(match);

  const watchLinks = servers.length
    ? servers.map((server) => `
        <button
          class="football-match-open"
          type="button"
          data-football-match-index="${matchIndex}"
          data-football-server-index="${servers.indexOf(server)}"
        >
          WATCH · ${escapeFootballText(server.server || "Server")}
        </button>
      `).join("")
    : "<p>No stream currently available.</p>";

  return `
    <article class="football-match-card">
      ${poster ? `
        <img
          class="football-match-poster"
          src="${escapedPoster}"
          alt="${title}"
          loading="lazy"
        >
        <div class="football-match-poster-fallback" hidden>
          Match poster unavailable
        </div>
      ` : `
        <div class="football-match-poster-fallback">
          Match poster unavailable
        </div>
      `}
      <h3>${title}</h3>
      <p>${league}</p>
      <p>${kickoff}</p>
      <div>${watchLinks}</div>
    </article>
  `;
}).join("");

fixtures.querySelectorAll(".football-match-poster").forEach((image) => {
  image.addEventListener("error", () => {
    const directSource = new URL(image.src).searchParams.get("url");
    if (directSource && image.src !== directSource) {
      image.src = directSource;
      return;
    }
    image.hidden = true;
    const fallback = image.nextElementSibling;
    if (fallback) fallback.hidden = false;
  });
});

  } catch (error) {
    status.textContent = "Unable to load football matches.";
    if (retryButton) retryButton.hidden = false;
    fixtures.innerHTML =
      `<div class="empty">${escapeFootballText(error.message)}</div>`;
  }
}
window.loadFootballMatches = loadFootballMatches;

document.getElementById("football-retry")?.addEventListener("click", () => {
  loadFootballMatches();
});

function splitFootballTeams(tag) {
  const parts = String(tag || "").split(/\s+vs\s+/i);
  return {
    home: parts[0]?.trim() || "Home team",
    away: parts[1]?.trim() || "Away team"
  };
}

function footballServerChoices(match, matchIndex) {
  const servers = Array.isArray(match.iframes) ? match.iframes : [];
  return servers.map((server, serverIndex) => `
    <button
      class="football-match-open"
      type="button"
      data-football-match-index="${matchIndex}"
      data-football-server-index="${serverIndex}"
    >
      WATCH · ${escapeFootballText(server.server || "Server")}
    </button>
  `).join("");
}

async function openFootballMatch(match, server) {
  if (!await requireVerifiedPlaybackAccount() ||
      !localStorage.getItem("acumenfx_session")) {
    openAccountPage("signin");
    return;
  }

  const fixtures = document.getElementById("football-fixtures");
  const detail = document.getElementById("football-match-detail");
  const playerWrap = document.getElementById("embed-sportex-player-wrap");
  const iframe = document.getElementById("embed-sportex-player");
  const watchLinks = document.getElementById("football-watch-links");
  const detailStatus = document.getElementById("football-match-detail-status");

  if (!fixtures || !detail || !playerWrap || !iframe || !watchLinks ||
      !detailStatus) {
    console.error("Football player elements could not be found.");
    return;
  }

  const matchIndex = window.footballMatches.indexOf(match);
  const teams = splitFootballTeams(match.tag);
  document.getElementById("football-match-title").textContent =
    match.tag || "Football stream";
  document.getElementById("football-match-meta").textContent =
    `${match.league || "Football"} · ${
      match.kickoff ? "Kickoff (UTC+7): " + match.kickoff : "Kickoff unavailable"
    }`;
  document.getElementById("football-home-team").textContent = teams.home;
  document.getElementById("football-away-team").textContent = teams.away;
  document.getElementById("football-match-score").textContent = "- : -";
  document.getElementById("football-match-venue").textContent =
    match.venue || "Venue unavailable";

  watchLinks.innerHTML = footballServerChoices(match, matchIndex);
  fixtures.hidden = true;
  detail.hidden = false;
  iframe.onload = null;
  iframe.onerror = null;

  let serverUrl;
  try {
    serverUrl = new URL(server?.url || "");
    if (serverUrl.protocol !== "https:") throw new Error("Invalid protocol");
  } catch {
    detailStatus.textContent =
      "This stream URL is invalid. Choose another available server.";
    playerWrap.hidden = true;
    iframe.removeAttribute("src");
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }

  detailStatus.textContent = "Loading stream...";
  playerWrap.hidden = false;
  iframe.title = `${match.tag || "Football stream"} · ${
    server.server || "Server"
  }`;
  iframe.onload = () => {
    detailStatus.textContent =
      "Stream loaded. If it does not appear, try another server.";
  };
  iframe.onerror = () => {
    detailStatus.textContent =
      "Unable to load this stream. Try another available server.";
  };
  iframe.src = serverUrl.href;

  window.scrollTo({ top: 0, behavior: "smooth" });
}

function closeFootballPlayer() {
  const fixtures = document.getElementById("football-fixtures");
  const detail = document.getElementById("football-match-detail");
  const playerWrap = document.getElementById("embed-sportex-player-wrap");
  const iframe = document.getElementById("embed-sportex-player");

  if (iframe) {
    iframe.onload = null;
    iframe.onerror = null;
    iframe.removeAttribute("src");
  }
  if (playerWrap) playerWrap.hidden = true;
  if (detail) detail.hidden = true;
  if (fixtures) fixtures.hidden = false;

  window.scrollTo({ top: 0, behavior: "smooth" });
}

function escapeFootballText(value) {
  const entities = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  };

  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    return entities[character];
  });
}

function footballPosterUrl(value) {
  if (!value || ["null", "undefined"].includes(String(value).toLowerCase())) {
    return "";
  }
  const poster = safeImage(value);
  if (!poster) return "";
  return "https://acumenfx-streaming-auth.devineacumen.workers.dev" +
    "/api/football-poster?url=" + encodeURIComponent(poster);
}

const footballBackButton = document.getElementById("football-match-back");

if (footballBackButton) {
  footballBackButton.addEventListener("click", closeFootballPlayer);
}

document.getElementById("football-fixtures")?.addEventListener(
  "click",
  (event) => {
    const button = event.target.closest("[data-football-server-index]");
    if (!button) return;

    const match = window.footballMatches[
      Number(button.dataset.footballMatchIndex)
    ];
    const server = match?.iframes?.[
      Number(button.dataset.footballServerIndex)
    ];
    if (match && server) openFootballMatch(match, server);
  }
);

document.getElementById("football-watch-links")?.addEventListener(
  "click",
  (event) => {
    const button = event.target.closest("[data-football-server-index]");
    if (!button) return;

    const match = window.footballMatches[
      Number(button.dataset.footballMatchIndex)
    ];
    const server = match?.iframes?.[
      Number(button.dataset.footballServerIndex)
    ];
    if (match && server) openFootballMatch(match, server);
  }
);

document.querySelectorAll(".football-filter").forEach((button) => {
  button.addEventListener("click", () => {
    footballFilter = button.dataset.footballFilter;

    document.querySelectorAll(".football-filter").forEach((filterButton) => {
      filterButton.setAttribute(
        "aria-pressed",
        String(filterButton === button)
      );
    });

    const status = document.getElementById("football-status");
    if (status) status.textContent = "";

    const fixtures = document.getElementById("football-fixtures");
    const matches = window.footballMatches || [];

    const filteredMatches = matches.filter((match) => {
      return footballFilter === "all" ||
        getFootballMatchStatus(match) === footballFilter;
    });

    if (!filteredMatches.length) {
      fixtures.innerHTML = '<div class="empty">No matches in this category.</div>';
      return;
    }

    loadFootballMatches();
  });
});


