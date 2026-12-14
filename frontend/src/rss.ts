import type { Article } from "./content";

export type RssNewsItem = {
  id: string;
  title: string;
  summary: string;
  content?: string[];
  category: string;
  source: string;
  url: string;
  published: string | null;
  image?: string | null;
};

export function formatNewsDate(value: string | null): string {
  if (!value) return "DATE UNAVAILABLE";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "DATE UNAVAILABLE"
    : date.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      }).toUpperCase();
}

export function articleFromRss(article: RssNewsItem): Article {
  return {
    id: article.id,
    category: article.category,
    title: article.title,
    excerpt: article.summary,
    source: article.source,
    published: formatNewsDate(article.published),
    readTime: 0,
    image: article.image || "",
    sourceUrl: article.url,
    publishedAt: article.published,
    summary: article.summary ? [article.summary] : [],
    body: article.content?.length
      ? [{ heading: "Story details", paragraphs: article.content }]
      : [],
  };
}
