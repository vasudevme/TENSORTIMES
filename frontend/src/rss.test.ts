import { describe, expect, it } from "vitest";
import { articleFromRss, formatNewsDate } from "./rss";

describe("RSS story display", () => {
  it("preserves publisher content and formats publication dates", () => {
    const article = articleFromRss({
      id: "rss-123",
      title: "Current technology report",
      summary: "A feed-provided summary.",
      category: "Artificial Intelligence",
      source: "Example News",
      url: "https://example.com/story",
      published: "2026-12-13T00:00:00.000Z",
      image: "https://images.example.com/story.jpg",
    });

    expect(article).toMatchObject({
      id: "rss-123",
      title: "Current technology report",
      excerpt: "A feed-provided summary.",
      category: "Artificial Intelligence",
      source: "Example News",
      sourceUrl: "https://example.com/story",
      publishedAt: "2026-12-13T00:00:00.000Z",
      image: "https://images.example.com/story.jpg",
      summary: ["A feed-provided summary."],
    });
    expect(article.published).toContain("2026");
  });

  it("handles absent or invalid feed publication dates", () => {
    expect(formatNewsDate(null)).toBe("DATE UNAVAILABLE");
    expect(formatNewsDate("not-a-date")).toBe("DATE UNAVAILABLE");
  });
});
