import calendar
import hashlib
import html.parser
import ipaddress
import logging
import os
import re
import threading
import time
from collections import Counter
from datetime import datetime, timezone
from urllib.error import URLError
from urllib.parse import urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

import feedparser


logger = logging.getLogger(__name__)

DEFAULT_FEED_URLS = (
    "https://feeds.bbci.co.uk/news/technology/rss.xml",
    "https://www.nasa.gov/news-release/feed/",
    "https://www.theverge.com/rss/index.xml",
)
FEED_TIMEOUT_SECONDS = 8
MAX_FEED_BYTES = 1_000_000
MAX_FEEDS = 6
MAX_ARTICLES = 60
MAX_CONTENT_CHARS = 2_000
MAX_ARTICLE_URL_LENGTH = 2_000
CACHE_TTL_SECONDS = 900

_cache_lock = threading.Lock()
_refresh_lock = threading.Lock()
_cache: tuple[tuple[str, ...], float, dict] | None = None


class NewsFeedUnavailable(Exception):
    pass


_BOILERPLATE_PREFIXES = (
    "discover the cosmos!",
    "tomorrow's picture:",
    "a service of:",
    "the post ",
    "appeared first on ",
    "read more",
    "continue reading",
)
_SPACE_BEFORE_PUNCT_RE = re.compile(r"\s+([.,;!?])")
_TRAILING_ELLIPSIS_RE = re.compile(r"(?:\s*\[\s*(?:\.\.\.|…)\s*\]|\s*…)\s*$")
_METADATA_LINE_RE = re.compile(r"^[A-Za-z][A-Za-z0-9 &/'-]{1,32}:\s+\S")


class _TextExtractor(html.parser.HTMLParser):
    _SKIP_TAGS = frozenset({"nav", "header", "footer", "aside", "script", "style", "noscript"})

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in self._SKIP_TAGS:
            self._skip_depth += 1

    def handle_endtag(self, tag: str) -> None:
        if tag in self._SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self.parts.append(data)


class _ParagraphExtractor(html.parser.HTMLParser):
    _BLOCK_TAGS = frozenset(
        {"p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "tr"}
    )
    _SKIP_TAGS = frozenset({"nav", "header", "footer", "aside", "script", "style", "noscript"})

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.paragraphs: list[str] = []
        self._current: list[str] = []
        self._skip_depth = 0

    def _flush(self) -> None:
        text = " ".join(" ".join(self._current).split())
        text = _SPACE_BEFORE_PUNCT_RE.sub(r"\1", text)
        if text:
            self.paragraphs.append(text)
        self._current = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in self._SKIP_TAGS:
            self._flush()
            self._skip_depth += 1
        elif self._skip_depth == 0 and tag in self._BLOCK_TAGS:
            self._flush()

    def handle_endtag(self, tag: str) -> None:
        if tag in self._SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1
        elif self._skip_depth == 0 and tag in self._BLOCK_TAGS:
            self._flush()

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self._current.append(data)

    def close(self) -> None:
        super().close()
        self._flush()


class _ImageExtractor(html.parser.HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.urls: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        if tag == "img":
            self.urls.extend(
                value
                for key in ("src", "data-src", "srcset")
                if (value := attributes.get(key))
            )
        elif tag == "source" and attributes.get("srcset"):
            self.urls.append(attributes["srcset"])


def _plain_text(value: str) -> str:
    extractor = _TextExtractor()
    extractor.feed(value)
    text = " ".join(" ".join(extractor.parts).split())
    return _SPACE_BEFORE_PUNCT_RE.sub(r"\1", text)


def _extract_paragraphs(value: str) -> list[str]:
    extractor = _ParagraphExtractor()
    extractor.feed(value)
    extractor.close()
    return extractor.paragraphs


def _clean_paragraphs(paragraphs: list[str], title: str = "") -> list[str]:
    normalized_title = title.strip().lower()
    seen: set[str] = set()
    cleaned: list[str] = []
    for raw in paragraphs:
        text = _TRAILING_ELLIPSIS_RE.sub("", raw).strip()
        if not text:
            continue
        lowered = text.lower()
        if lowered == normalized_title or lowered in seen:
            continue
        if any(lowered.startswith(prefix) for prefix in _BOILERPLATE_PREFIXES):
            continue
        # Drop standalone navigation/menu labels (short fragments without sentence punctuation).
        if (
            len(text) < 40
            and not _METADATA_LINE_RE.match(text)
            and not any(punct in text for punct in ".?!")
        ):
            continue
        # Strip leading "Explanation:" label when followed by full prose.
        if lowered.startswith("explanation:") and len(text) > 80:
            text = text[len("explanation:") :].strip()
        seen.add(lowered)
        cleaned.append(text)
    return cleaned


def _summarize_paragraphs(paragraphs: list[str], fallback: str, max_chars: int = 420) -> str:
    narrative = [
        p for p in paragraphs if len(p) >= 45 and not _METADATA_LINE_RE.match(p)
    ]
    source_text = " ".join(narrative[:2]) if narrative else fallback
    source_text = _TRAILING_ELLIPSIS_RE.sub("", source_text).strip()
    if len(source_text) <= max_chars:
        return source_text
    cutoff = source_text[:max_chars]
    for separator in (". ", "! ", "? "):
        idx = cutoff.rfind(separator)
        if idx >= max_chars // 3:
            return cutoff[: idx + 1].strip()
    word_cut = cutoff.rsplit(" ", 1)[0].strip()
    return (word_cut or cutoff).rstrip(",;:") + "."


def _extract_article_content(
    entry: dict, fallback_summary: str, title: str = ""
) -> list[str]:
    candidates: list[list[str]] = []
    for item in entry.get("content", []):
        if isinstance(item, dict) and item.get("value"):
            raw_paragraphs = _extract_paragraphs(str(item["value"]))
            paragraphs = _clean_paragraphs(raw_paragraphs, title) or raw_paragraphs
            if paragraphs:
                candidates.append(paragraphs)

    raw_summary = str(entry.get("summary", entry.get("description", "")) or "")
    if raw_summary:
        raw_paragraphs = _extract_paragraphs(raw_summary)
        paragraphs = _clean_paragraphs(raw_paragraphs, title) or raw_paragraphs
        if paragraphs:
            candidates.append(paragraphs)

    best = max(
        candidates,
        key=lambda paragraphs: sum(len(paragraph) for paragraph in paragraphs),
        default=[fallback_summary] if fallback_summary else [],
    )
    bounded: list[str] = []
    total_chars = 0
    for paragraph in best:
        if total_chars >= MAX_CONTENT_CHARS:
            break
        remaining = MAX_CONTENT_CHARS - total_chars
        if len(paragraph) > remaining:
            bounded.append(paragraph[:remaining].rstrip() + "...")
            break
        bounded.append(paragraph)
        total_chars += len(paragraph)
    return bounded


def _safe_image_url(value: object) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    candidates = value.strip().split(",", 1)[0].split()
    if not candidates:
        return None
    url = candidates[0]
    try:
        _validate_https_url(url)
    except ValueError:
        return None
    return url


def _validate_https_url(url: str, expected_host: str | None = None):
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError as error:
        raise ValueError("URL is invalid.") from error
    host = (parts.hostname or "").lower().rstrip(".")
    if (
        parts.scheme != "https"
        or not host
        or parts.username
        or parts.password
        or port not in (None, 443)
        or (expected_host is not None and host != expected_host.lower().rstrip("."))
    ):
        raise ValueError("URL must use HTTPS on the original host and standard port.")
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        address = None
    if address is not None and not address.is_global:
        raise ValueError("URL must not target a private or reserved IP address.")
    return parts


class _SameHostHTTPSRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, request, file, code, message, headers, new_url):
        destination = urljoin(request.full_url, new_url)
        current_host = urlsplit(request.full_url).hostname
        try:
            _validate_https_url(destination, expected_host=current_host)
        except ValueError as error:
            raise URLError("RSS redirects must remain on the same public HTTPS host.") from error
        return super().redirect_request(
            request, file, code, message, headers, destination
        )


def _extract_image_url(entry: dict) -> str | None:
    media_items = []
    for field in ("media_thumbnail", "media_content", "enclosures"):
        items = entry.get(field, [])
        if isinstance(items, dict):
            items = [items]
        media_items.extend((item, field == "media_thumbnail") for item in items)

    for group in entry.get("media_groups", []):
        media_items.extend((item, False) for item in group.get("contents", []))

    for item, is_thumbnail in media_items:
        if not isinstance(item, dict):
            continue
        url = item.get("url") or item.get("href")
        media_type = str(item.get("type", "")).lower()
        medium = str(item.get("medium", "")).lower()
        if not is_thumbnail and (
            (media_type and not media_type.startswith("image/"))
            or (medium and medium != "image")
        ):
            continue
        safe_url = _safe_image_url(url)
        if not safe_url:
            continue
        if not is_thumbnail and not media_type and not medium:
            path = urlsplit(safe_url).path.lower()
            if not path.endswith((".avif", ".gif", ".jpeg", ".jpg", ".png", ".webp")):
                continue
        return safe_url

    for link in entry.get("links", []):
        if not isinstance(link, dict) or link.get("rel") != "enclosure":
            continue
        media_type = str(link.get("type", "")).lower()
        if media_type and not media_type.startswith("image/"):
            continue
        safe_url = _safe_image_url(link.get("href"))
        if safe_url:
            return safe_url

    html_values = [
        str(value)
        for value in (entry.get("summary", ""), entry.get("description", ""))
        if value
    ]
    html_values.extend(
        str(item.get("value", ""))
        for item in entry.get("content", [])
        if isinstance(item, dict) and item.get("value")
    )
    for value in html_values:
        extractor = _ImageExtractor()
        extractor.feed(value)
        for candidate in extractor.urls:
            safe_url = _safe_image_url(candidate)
            if safe_url:
                return safe_url
    return None


def _feed_urls() -> tuple[str, ...]:
    configured = os.getenv("RSS_FEED_URLS", "")
    urls = tuple(
        dict.fromkeys(
            item.strip()
            for item in (configured.split(",") if configured else DEFAULT_FEED_URLS)
            if item.strip()
        )
    )
    if not urls or len(urls) > MAX_FEEDS:
        raise ValueError(f"Configure between 1 and {MAX_FEEDS} RSS feed URLs.")
    for url in urls:
        try:
            _validate_https_url(url)
        except ValueError:
            raise ValueError("RSS_FEED_URLS must contain valid HTTPS URLs.")
    return urls


def _download_feed(url: str) -> bytes:
    request = Request(
        url,
        headers={
            "Accept": "application/atom+xml, application/rss+xml, application/xml, text/xml",
            "User-Agent": "Tensortimes/1.0 RSS reader",
        },
    )
    opener = build_opener(_SameHostHTTPSRedirectHandler())
    with opener.open(request, timeout=FEED_TIMEOUT_SECONDS) as response:
        body = response.read(MAX_FEED_BYTES + 1)
    if len(body) > MAX_FEED_BYTES:
        raise ValueError("RSS feed exceeded the maximum response size.")
    return body


def _category_for(title: str, summary: str) -> str:
    text = f"{title} {summary}".lower()
    rules = (
        ("Artificial Intelligence", ("artificial intelligence", "machine learning", "llm", "chatgpt", " ai ")),
        ("Cybersecurity", ("cybersecurity", "security", "vulnerability", "malware", "ransomware")),
        ("Software Development", ("software", "developer", "programming", "open source", "github")),
        ("Robotics", ("robot", "robotics", "automation")),
        ("Cloud Computing", ("cloud", "data center", "datacenter", "computing")),
        ("Startups", ("startup", "venture capital", "funding round")),
        ("Science & Space", (" nasa", "space", "astronomy", "galaxy", "science")),
        ("Consumer Technology", ("smartphone", "consumer", "gadget", "device")),
    )
    return next(
        (category for category, keywords in rules if any(keyword in text for keyword in keywords)),
        "Technology",
    )


def _parse_feed(body: bytes, feed_url: str) -> tuple[str, list[dict]]:
    parsed = feedparser.parse(body)
    entries = parsed.entries
    if parsed.bozo and not entries:
        raise ValueError("Feed content could not be parsed.")

    feed_title = _plain_text(str(parsed.feed.get("title", "")))
    source = feed_title or urlsplit(feed_url).hostname or "RSS source"
    articles = []
    for entry in entries:
        title = _plain_text(str(entry.get("title", "")))[:240]
        link = str(entry.get("link", "")).strip()
        try:
            _validate_https_url(link)
        except ValueError:
            continue
        if not title or len(link) > MAX_ARTICLE_URL_LENGTH:
            continue

        raw_summary_text = _plain_text(
            str(entry.get("summary", entry.get("description", "")))
        )
        content = _extract_article_content(entry, raw_summary_text, title)
        summary = _summarize_paragraphs(content, raw_summary_text)[:600]
        published = None
        parsed_date = entry.get("published_parsed") or entry.get("updated_parsed")
        if parsed_date:
            timestamp = calendar.timegm(parsed_date)
            published = datetime.fromtimestamp(timestamp, timezone.utc).isoformat()

        articles.append(
            {
                "id": hashlib.sha256(link.encode("utf-8")).hexdigest()[:24],
                "title": title,
                "summary": summary,
                "content": content,
                "category": _category_for(title, summary),
                "source": source[:100],
                "url": link,
                "published": published,
                "image": _extract_image_url(entry),
            }
        )
    return source[:100], articles


def _refresh_news(urls: tuple[str, ...]) -> dict:
    global _cache

    articles_by_id: dict[str, dict] = {}
    sources = []
    successful_feeds = 0
    for url in urls:
        host = urlsplit(url).hostname or "RSS source"
        try:
            body = _download_feed(url)
            source, articles = _parse_feed(body, url)
            successful_feeds += 1
            sources.append({"name": source, "status": "ok", "articles": len(articles)})
            for article in articles:
                articles_by_id.setdefault(article["id"], article)
        except (URLError, TimeoutError, OSError, ValueError) as error:
            logger.warning("RSS source %s failed (%s).", host, type(error).__name__)
            sources.append(
                {
                    "name": host,
                    "status": "unavailable",
                    "message": "This feed could not be reached or parsed.",
                }
            )

    if successful_feeds == 0:
        raise NewsFeedUnavailable("All configured RSS feeds are temporarily unavailable.")

    articles = sorted(
        articles_by_id.values(),
        key=lambda item: item["published"] or "",
        reverse=True,
    )[:MAX_ARTICLES]
    category_counts = Counter(article["category"] for article in articles)
    result = {
        "articles": articles,
        "sources": sources,
        "trending_topics": [
            {"name": name, "count": count}
            for name, count in category_counts.most_common(5)
        ],
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "cache_seconds": CACHE_TTL_SECONDS,
        "stale": False,
    }
    with _cache_lock:
        _cache = (urls, time.monotonic(), result)
    return result


def get_news() -> dict:
    urls = _feed_urls()
    now = time.monotonic()
    with _cache_lock:
        cached = _cache
        if cached and cached[0] == urls and now - cached[1] < CACHE_TTL_SECONDS:
            return cached[2]

    if cached and cached[0] == urls:
        if not _refresh_lock.acquire(blocking=False):
            return {**cached[2], "stale": True}
        try:
            try:
                return _refresh_news(urls)
            except NewsFeedUnavailable:
                return {**cached[2], "stale": True}
        finally:
            _refresh_lock.release()

    with _refresh_lock:
        with _cache_lock:
            cached = _cache
            if cached and cached[0] == urls and time.monotonic() - cached[1] < CACHE_TTL_SECONDS:
                return cached[2]
        return _refresh_news(urls)


def find_article(article_id: str) -> dict | None:
    return next(
        (article for article in get_news()["articles"] if article["id"] == article_id),
        None,
    )
