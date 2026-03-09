import express from "express";
import cors from "cors";
import crypto from "crypto";

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT ?? 3000;
const ADMIN_KEY = process.env.ADMIN_KEY ?? "change-me";

function id(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

function token() {
  return crypto.randomBytes(24).toString("hex");
}

// -------------------------
// in-memory "db"
// -------------------------
let users = new Set();
let tokenToUser = new Map(); // token -> username
let posts = []; // newest-first
let comments = []; // flat list

function seed() {
  users = new Set(["alex", "sam", "taylor", "jacob"]);
  tokenToUser = new Map();

  posts = [
    {
      id: "p_seed_1",
      author: "jacob",
      text: "Welcome to the class feed 👋",
      createdAt: Date.now() - 1000 * 60 * 60,
    },
  ];

  comments = [];

  posts.sort((a, b) => b.createdAt - a.createdAt);
}
seed();

// -------------------------
// helpers / middleware
// -------------------------
function error(res, status, message) {
  return res.status(status).json({ error: message });
}

function getValidText(value) {
  const text = String(value ?? "").trim();
  if (!text) return { error: "text is required" };
  if (text.length > 280) return { error: "text must be <= 280 chars" };
  return { text };
}

function requireAuth(req, res, next) {
  const auth = req.header("Authorization");
  if (!auth) return error(res, 401, "Missing Authorization header");

  const [type, tok] = auth.split(" ");
  if (type !== "Bearer" || !tok) {
    return error(res, 401, "Invalid Authorization header format");
  }

  const username = tokenToUser.get(tok);
  if (!username) return error(res, 401, "Invalid or expired token");

  req.user = { username, token: tok };
  next();
}

function requireAdmin(req, res, next) {
  const key = req.header("X-Admin-Key");
  if (!key || key !== ADMIN_KEY) return error(res, 403, "Forbidden (admin)");
  next();
}

function attachCommentsToPosts(postList) {
  const byPost = new Map();

  for (const c of comments) {
    if (!byPost.has(c.postId)) byPost.set(c.postId, []);
    byPost.get(c.postId).push(c);
  }

  for (const arr of byPost.values()) {
    arr.sort((a, b) => a.createdAt - b.createdAt);
  }

  return postList.map((p) => {
    const cs = byPost.get(p.id) ?? [];
    return {
      ...p,
      commentCount: cs.length,
      comments: cs,
    };
  });
}

// -------------------------
// routes
// -------------------------
app.get("/", (req, res) => {
  res.json({ ok: true, name: "class-feed-api" });
});

app.post("/login", (req, res) => {
  const username = String(req.body?.username ?? "").trim().toLowerCase();

  if (!username) return error(res, 400, "username is required");
  if (username.length > 20) return error(res, 400, "username must be <= 20 chars");
  if (!/^[a-z0-9_]+$/.test(username)) {
    return error(res, 400, "username can only use a-z, 0-9, underscore");
  }

  console.log("got login request for:", username);

  users.add(username);

  const t = token();
  tokenToUser.set(t, username);

  res.json({ token: t, user: { username } });
});

app.get("/feed", requireAuth, (req, res) => {
  const authorsRaw = String(req.query.authors ?? "").trim();

  let filtered = posts;
  if (authorsRaw) {
    const wanted = new Set(
      authorsRaw
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );

    filtered = posts.filter((p) => wanted.has(p.author));
  }

  res.json({ posts: attachCommentsToPosts(filtered) });
});

app.post("/posts", requireAuth, (req, res) => {
  const { text, error: textError } = getValidText(req.body?.text);
  if (textError) return error(res, 400, textError);

  const post = {
    id: id("p"),
    author: req.user.username,
    text,
    createdAt: Date.now(),
  };

  posts.unshift(post);

  res.status(201).json({
    post: {
      ...post,
      commentCount: 0,
      comments: [],
    },
  });
});

app.put("/posts/:id", requireAuth, (req, res) => {
  const post = posts.find((p) => p.id === req.params.id);
  if (!post) return error(res, 404, "post not found");

  if (post.author !== req.user.username) {
    return error(res, 403, "you can only edit your own posts");
  }

  const { text, error: textError } = getValidText(req.body?.text);
  if (textError) return error(res, 400, textError);

  post.text = text;
  post.updatedAt = Date.now();

  const hydratedPost = attachCommentsToPosts([post])[0];
  res.json({ post: hydratedPost });
});

app.post("/posts/:id/comments", requireAuth, (req, res) => {
  const postId = req.params.id;
  const postExists = posts.some((p) => p.id === postId);
  if (!postExists) return error(res, 404, "post not found");

  const { text, error: textError } = getValidText(req.body?.text);
  if (textError) return error(res, 400, textError);

  const comment = {
    id: id("c"),
    postId,
    author: req.user.username,
    text,
    createdAt: Date.now(),
  };

  comments.push(comment);
  res.status(201).json({ comment });
});

app.put("/comments/:id", requireAuth, (req, res) => {
  const comment = comments.find((c) => c.id === req.params.id);
  if (!comment) return error(res, 404, "comment not found");

  if (comment.author !== req.user.username) {
    return error(res, 403, "you can only edit your own comments");
  }

  const { text, error: textError } = getValidText(req.body?.text);
  if (textError) return error(res, 400, textError);

  comment.text = text;
  comment.updatedAt = Date.now();

  res.json({ comment });
});

// -------------------------
// admin
// -------------------------
app.delete("/admin/posts/:id", requireAdmin, (req, res) => {
  const postId = req.params.id;
  const before = posts.length;

  posts = posts.filter((p) => p.id !== postId);
  comments = comments.filter((c) => c.postId !== postId);

  if (posts.length === before) return error(res, 404, "post not found");

  res.json({ ok: true });
});

app.delete("/admin/comments/:id", requireAdmin, (req, res) => {
  const commentId = req.params.id;
  const before = comments.length;

  comments = comments.filter((c) => c.id !== commentId);
  if (comments.length === before) return error(res, 404, "comment not found");

  res.json({ ok: true });
});

app.post("/admin/seed", requireAdmin, (req, res) => {
  seed();
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`class feed api running on :${PORT}`);
});