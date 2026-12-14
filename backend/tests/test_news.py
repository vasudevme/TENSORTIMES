import time
from urllib.error import URLError
from urllib.request import Request

import news
import pytest


RSS_SAMPLE = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>TECHPULSE Test Source</title>
    <item>
      <title>New AI research update</title>
      <link>https://example.com/articles/ai-update</link>
      <description><![CDATA[<p>A short <b>technology</b> summary.</p>]]></description>
      <pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>
"""


def test_parse_feed_normalizes_story_fields():
    source, articles = news._parse_feed(
        RSS_SAMPLE,
        "https://example.com/feed.xml",
    )

    assert source == "TECHPULSE Test Source"
    assert len(articles) == 1
    assert articles[0]["title"] == "New AI research update"
    assert articles[0]["summary"] == "A short technology summary."
    assert articles[0]["category"] == "Artificial Intelligence"
    assert articles[0]["source"] == source
    assert articles[0]["url"] == "https://example.com/articles/ai-update"
    assert articles[0]["published"] == "2026-12-12T10:00:00+00:00"
    assert articles[0]["image"] is None


def test_parse_feed_extracts_https_media_thumbnail():
    sample = RSS_SAMPLE.replace(
        b'<rss version="2.0">',
        b'<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">',
    ).replace(
        b"</item>",
        b'<media:thumbnail url="https://images.example.com/ai-update.jpg" /></item>',
    )

    _, articles = news._parse_feed(sample, "https://example.com/feed.xml")

    assert articles[0]["image"] == "https://images.example.com/ai-update.jpg"


def test_parse_feed_ignores_unsafe_image_urls_and_uses_safe_html_image():
    sample = RSS_SAMPLE.replace(
        b"</item>",
        b'<enclosure url="javascript:alert(1)" type="image/jpeg" /></item>',
    ).replace(
        b"</description>",
        b'<img src="javascript:alert(1)" /><img src="https://images.example.com/story.webp" /></description>',
    )

    _, articles = news._parse_feed(sample, "https://example.com/feed.xml")

    assert articles[0]["image"] == "https://images.example.com/story.webp"


def test_feed_urls_reject_non_https_urls(monkeypatch):
    monkeypatch.setenv("RSS_FEED_URLS", "http://example.com/feed.xml")

    with pytest.raises(ValueError, match="valid HTTPS"):
        news._feed_urls()


@pytest.mark.parametrize(
    "url",
    [
        "https://127.0.0.1/feed.xml",
        "https://169.254.169.254/latest/meta-data/",
        "https://example.com:8443/feed.xml",
        "https://user@example.com/feed.xml",
    ],
)
def test_feed_urls_reject_private_hosts_nonstandard_ports_and_userinfo(monkeypatch, url):
    monkeypatch.setenv("RSS_FEED_URLS", url)

    with pytest.raises(ValueError, match="valid HTTPS"):
        news._feed_urls()


def test_rss_redirects_cannot_switch_to_another_or_private_host():
    handler = news._SameHostHTTPSRedirectHandler()
    request = Request("https://feeds.example.com/feed.xml")

    with pytest.raises(URLError, match="same public HTTPS host"):
        handler.redirect_request(
            request,
            None,
            302,
            "Found",
            {},
            "https://169.254.169.254/latest/meta-data/",
        )


def test_article_links_reject_userinfo_and_nonstandard_ports():
    sample = RSS_SAMPLE.replace(
        b"https://example.com/articles/ai-update",
        b"https://example.com:8443/articles/ai-update",
    )

    _, articles = news._parse_feed(sample, "https://example.com/feed.xml")

    assert articles == []


def test_get_news_caches_successful_feed_results(monkeypatch):
    calls = []
    monkeypatch.setenv("RSS_FEED_URLS", "https://example.com/feed.xml")
    monkeypatch.setattr(news, "_cache", None)
    monkeypatch.setattr(
        news,
        "_download_feed",
        lambda url: calls.append(url) or RSS_SAMPLE,
    )

    first = news.get_news()
    second = news.get_news()

    assert len(calls) == 1
    assert first == second
    assert first["sources"] == [
        {"name": "TECHPULSE Test Source", "status": "ok", "articles": 1}
    ]


def test_get_news_serves_stale_cache_when_all_feeds_are_down(monkeypatch):
    urls = ("https://example.com/feed.xml",)
    previous = {
        "articles": [{"id": "cached-story", "title": "Cached story"}],
        "sources": [{"name": "Example", "status": "ok", "articles": 1}],
        "trending_topics": [],
        "updated_at": "2026-12-12T10:00:00+00:00",
        "cache_seconds": news.CACHE_TTL_SECONDS,
        "stale": False,
    }
    monkeypatch.setenv("RSS_FEED_URLS", urls[0])
    monkeypatch.setattr(
        news,
        "_cache",
        (urls, time.monotonic() - news.CACHE_TTL_SECONDS - 1, previous),
    )

    def fail_download(url):
        raise URLError("offline")

    monkeypatch.setattr(news, "_download_feed", fail_download)

    result = news.get_news()

    assert result["articles"] == previous["articles"]
    assert result["stale"] is True


def test_parse_feed_extracts_fuller_feed_content_paragraphs():
    sample = RSS_SAMPLE.replace(
        b'<rss version="2.0">',
        b'<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">',
    ).replace(
        b"</item>",
        (
            b"<content:encoded><![CDATA["
            b"<p>First full paragraph from the feed.</p>"
            b"<p>Second full paragraph with more details.</p>"
            b"]]></content:encoded></item>"
        ),
    )

    _, articles = news._parse_feed(sample, "https://example.com/feed.xml")

    assert articles[0]["summary"] == "A short technology summary."
    assert articles[0]["content"] == [
        "First full paragraph from the feed.",
        "Second full paragraph with more details.",
    ]


def test_parse_feed_strips_navigation_noise_and_summarizes_cleanly():
    sample = RSS_SAMPLE.replace(
        b'<rss version="2.0">',
        b'<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">',
    ).replace(
        b"<description><![CDATA[<p>A short <b>technology</b> summary.</p>]]></description>",
        b"<description><![CDATA[APOD Science Archive Submissions [...] ]]></description>",
    ).replace(
        b"</item>",
        (
            b"<content:encoded><![CDATA["
            b"<nav><a>APOD</a><a>Science</a></nav>"
            b"<p>Archive</p><p>Search</p>"
            b"<p>Discover the cosmos! Each day a different image is featured.</p>"
            b"<p>Explanation: Based on its orbit , 3200 Phaethon is the parent body of the Geminids.</p>"
            b"<p>Date: December 12, 2026</p>"
            b"]]></content:encoded></item>"
        ),
    )

    _, articles = news._parse_feed(sample, "https://example.com/feed.xml")

    assert articles[0]["summary"] == (
        "Based on its orbit, 3200 Phaethon is the parent body of the Geminids."
    )
    assert articles[0]["content"] == [
        "Based on its orbit, 3200 Phaethon is the parent body of the Geminids.",
        "Date: December 12, 2026",
    ]


def test_parse_feed_skips_urls_exceeding_firestore_limit():
    long_url = ("https://example.com/articles/" + ("a" * 2000)).encode("utf-8")
    sample = RSS_SAMPLE.replace(b"https://example.com/articles/ai-update", long_url)

    _, articles = news._parse_feed(sample, "https://example.com/feed.xml")

    assert articles == []
