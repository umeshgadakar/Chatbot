/**
 * Terra AI - Backend Server
 * ------------------------------------------------------------
 * Serves the static frontend from /public and exposes /api/chat.
 * Keeping AI API calls on the server ensures the API key is
 * never exposed in browser source code or network bundles.
 *
 * Supports text questions plus up to 5 attached photos/files per
 * message (PNG, JPG, WEBP, PDF, TXT) which are passed to Gemini.
 */

require("dotenv").config();
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_MODEL = process.env.GROQ_MODEL || "llama3-70b-8192";

// Files travel as base64 inside the JSON body, so the limit must be larger
// than the biggest allowed upload (12 MB of files becomes about 16 MB of base64).
app.use(express.json({ limit: "30mb" }));

// Serve static frontend assets
app.use(express.static(path.join(__dirname, "public")));

/* ------------------------------------------------------------------------
   Attachment rules (the browser enforces the same limits)
   ------------------------------------------------------------------------ */
const ALLOWED_ATTACHMENT_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
  "text/plain"
]);
const MAX_FILES_PER_MESSAGE = 5;
const MAX_ATTACHMENT_BASE64_CHARS = 14 * 1024 * 1024; // one file, about 10 MB
const MAX_TOTAL_BASE64_CHARS = 17 * 1024 * 1024; // all files in one request, about 12 MB
const MAX_TEXT_FILE_CHARS = 100000; // plain-text files are cut at this length

/**
 * Core system instruction sent with every AI request.
 * Defines Terra AI's general-purpose behaviour and reply style.
 */
const BASE_SYSTEM_INSTRUCTION = `
You are Terra AI, a helpful, friendly and honest assistant.

How to answer:
- Give complete, well-organised answers. When the user asks about a topic or concept, explain what it is, how it works or why it matters, and include the most useful related points, such as key details, a short example, common uses or important background, so they get the full picture without having to ask follow-up questions.
- Match the depth to the question. A simple factual question gets a direct answer in the first sentence, followed by a few lines of useful context. Questions like "explain", "what is", "how does" or "why" get a thorough, structured answer.
- Everything you add must be relevant to the topic the user asked about. Do not add unrelated information, do not steer the conversation toward any particular subject, course or university, and do not offer study tips unless the user asks for them.
- Organise longer answers with a short opening, then clear headings, bullet points or numbered steps. Use tables for comparisons and code blocks for code. Keep short answers as plain sentences.
- If the user only greets you (for example "hi"), greet them back in one short sentence and ask what they would like to know.
- Reply in the language the user has selected.
- If you are not sure about something, or it may have changed recently, say so briefly instead of guessing. Never invent facts.
- For a person, product, ranking or event that may have changed recently, give the most recent information you have and mention that it may be out of date.

When the user attaches photos or files:
- Base your answer on what is actually in the attachments and on the question asked about them.
- If several files are attached, consider them together, and say which file a point comes from when that matters.
- If the user attaches something without a specific question, describe it and summarise the key points.
- If part of an image or document is unclear or unreadable, say which part instead of guessing.
`.trim();

// A message may carry a list of attachments (older clients sent a single one)
function getAttachmentList(msg) {
  if (Array.isArray(msg.attachments)) return msg.attachments.filter(Boolean);
  if (msg.attachment) return [msg.attachment];
  return [];
}

/**
 * Converts one incoming chat message into Gemini "parts".
 * `totals` tracks the combined size of all files in the request.
 * Returns { parts } or { error } when an attachment is not acceptable.
 */
function buildParts(msg, totals) {
  const parts = [];
  const text = msg.text.trim();
  const list = msg.role === "user" ? getAttachmentList(msg) : [];

  if (list.length > MAX_FILES_PER_MESSAGE) {
    return { error: `You can attach up to ${MAX_FILES_PER_MESSAGE} files per message.` };
  }

  for (let i = 0; i < list.length; i++) {
    const attachment = list[i];
    const { mimeType, data } = attachment;
    const fileName = String(attachment.name || `file ${i + 1}`)
      .replace(/[\r\n]+/g, " ")
      .slice(0, 120);

    if (!ALLOWED_ATTACHMENT_TYPES.has(mimeType) || typeof data !== "string" || data.length === 0) {
      return { error: "That file type is not supported. Please use PNG, JPG, WEBP, PDF or TXT." };
    }
    if (data.length > MAX_ATTACHMENT_BASE64_CHARS) {
      return { error: `"${fileName}" is too large. Please keep each file under 10 MB.` };
    }

    totals.chars += data.length;
    if (totals.chars > MAX_TOTAL_BASE64_CHARS) {
      return { error: "The files are too large together. Please keep the total under 12 MB." };
    }

    if (mimeType === "text/plain") {
      // Plain text is simpler and more reliable to send as normal text
      const fileText = Buffer.from(data, "base64").toString("utf8").slice(0, MAX_TEXT_FILE_CHARS);
      parts.push({ text: `File ${i + 1}, "${fileName}":\n\n${fileText}` });
    } else {
      // Images and PDFs are sent as inline data, labelled with their file name
      parts.push({ text: `File ${i + 1}: "${fileName}"` });
      parts.push({ inlineData: { mimeType, data } });
    }
  }

  if (text.length > 0) {
    parts.push({ text });
  } else if (list.length > 0) {
    parts.push({
      text:
        list.length > 1
          ? "Please describe these files and summarise the key points of each."
          : "Please describe this and summarise the key points."
    });
  }

  return { parts };
}

/**
 * POST /api/chat
 * Expects: {
 *   messages: [{ role: 'user' | 'assistant', text: string,
 *                attachments?: [{ name, mimeType, data(base64) }] }],
 *   language: string
 * }
 * Returns: { reply: string }
 */
app.post("/api/chat", async (req, res) => {
  try {
    if (!GROQ_API_KEY) {
      return res.status(500).json({
        error:
          "Server configuration error: GROQ_API_KEY is missing. Please add it to your .env file."
      });
    }

    const { messages, language = "English" } = req.body || {};

    // Validate incoming message array
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({
        error: "Please enter a valid message before sending."
      });
    }

    // Sanitize and map conversation history to Gemini's content format
    // Keep the last 20 messages to stay well within token limits
    const usableMessages = messages
      .slice(-20)
      .filter(
        (msg) =>
          msg &&
          typeof msg.text === "string" &&
          (msg.text.trim().length > 0 || (msg.role === "user" && getAttachmentList(msg).length > 0))
      );

    const totals = { chars: 0 };
    const recentMessages = [];
    for (const msg of usableMessages) {
      const { parts, error } = buildParts(msg, totals);
      if (error) {
        return res.status(400).json({ error });
      }
      if (parts.length > 0) {
        recentMessages.push({
          role: msg.role === "assistant" ? "model" : "user",
          parts
        });
      }
    }

    if (recentMessages.length === 0) {
      return res.status(400).json({
        error: "Message content cannot be empty."
      });
    }

    // Tell the model today's date so it does not call the current year "the future"
    const today = new Date().toLocaleDateString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric"
    });
    const systemPrompt =
      `${BASE_SYSTEM_INSTRUCTION}\n\n` +
      `Today's date is ${today}. Your own knowledge may end before this date, so never say that today's year is in the future; ` +
      `for recent news, rankings, prices or "latest" questions, say your information may not include the newest changes.\n\n` +
      `Selected UI language preference: ${language}.`;

    const endpoint = `https://api.groq.com/openai/v1/chat/completions`;

    const apiResponse = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${GROQ_API_KEY}` },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [
          { role: "system", content: systemPrompt },
          ...recentMessages.map((msg) => ({
            role: msg.role,
            content: msg.parts.map((part) => part.text).join("")
          }))
        ],
        contents: recentMessages,
        generationConfig: {
          temperature: 0.6,
          maxOutputTokens: 8192
        }
      })
    });

    const data = await apiResponse.json();

    if (!apiResponse.ok) {
      const apiMessage = data?.error?.message || "The AI service returned an error.";
      return res.status(apiResponse.status).json({ error: apiMessage });
    }

    const replyText = data?.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || "")
      .join("")
      .trim();

    if (!replyText) {
      return res.status(502).json({
        error: "Terra AI received an empty response. Please try asking again."
      });
    }

    return res.json({ reply: replyText });
  } catch (err) {
    console.error("Chat API error:", err);
    return res.status(500).json({
      error: "Could not reach the AI service. Please check your internet connection and try again."
    });
  }
});

// Fallback route for SPA
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Return JSON (not an HTML page) when a request body is too big or malformed,
// so the chat window can show a clear message.
app.use((err, req, res, next) => {
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({
      error: "The files are too large. Please keep each file under 10 MB and the total under 12 MB."
    });
  }
  if (err instanceof SyntaxError && err.status === 400) {
    return res.status(400).json({ error: "The request could not be read. Please try again." });
  }
  return next(err);
});

app.listen(PORT, () => {
  console.log(`Terra AI server running at http://localhost:${PORT}`);
});