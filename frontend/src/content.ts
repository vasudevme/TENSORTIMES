export type Article = {
  id: string;
  category: string;
  title: string;
  excerpt: string;
  source: string;
  published: string;
  readTime: number;
  image: string;
  sourceUrl?: string;
  publishedAt?: string | null;
  summary: string[];
  body: { heading: string; paragraphs: string[] }[];
};

export const categories = [
  "Artificial Intelligence",
  "Startups",
  "Software Development",
  "Cybersecurity",
  "Robotics",
  "Cloud Computing",
  "Consumer Technology",
  "Science & Space",
];

