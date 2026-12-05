
/**
 * TERRA AI - BACKEND SERVER
 * Groq API + Express
 */

require("dotenv").config();

const express = require("express");
const path = require("path");

const app = express();

const PORT = process.env.PORT || 3000;
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_MODEL =
  process.env.GROQ_MODEL || "llama-3.3-70b-versatile";

const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || "*";

// --------------------------------------------------
// MIDDLEWARE
// --------------------------------------------------

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", FRONTEND_ORIGIN);
  res.header(
    "Access-Control-Allow-Methods",
    "GET, POST, OPTIONS"
  );
  res.header(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization"
  );

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

app.use(express.json({ limit: "30mb" }));

// Serve frontend files if a public folder exists
app.use(express.static(path.join(__dirname, "public")));

// --------------------------------------------------
// ATTACHMENT CONFIGURATION
// --------------------------------------------------

const MAX_FILES_PER_MESSAGE = 5;
const MAX_ATTACHMENT_SIZE = 14 * 1024 * 1024;
const MAX_TOTAL_SIZE = 17 * 1024 * 1024;
const MAX_TEXT_LENGTH = 100000;

function getAttachmentList(msg) {
  if (Array.isArray(msg.attachments)) {
    return msg.attachments.filter(Boolean);
  }

  if (msg.attachment) {
    return [msg.attachment];
  }

  return [];
}

// Convert supported TXT attachments into text
function buildMessageContent(msg, totals) {
  const text = typeof msg.text === "string" ? msg.text.trim() : "";
  const attachments =
    msg.role === "user" ? getAttachmentList(msg) : [];

  if (attachments.length > MAX_FILES_PER_MESSAGE) {
    return {
      error: `You can attach up to ${MAX_FILES_PER_MESSAGE} files.`
    };
  }

  const contentParts = [];

  for (let i = 0; i < attachments.length; i++) {
    const file = attachments[i];

    if (
      file.mimeType !== "text/plain" ||
      typeof file.data !== "string" ||
      !file.data
    ) {
      return {
        error:
          "This backend currently supports TXT attachments only. Image and PDF processing needs a separate integration."
      };
    }

    if (file.data.length > MAX_ATTACHMENT_SIZE) {
      return {
        error: "The attached file is too large."
      };
    }

    totals.chars += file.data.length;

    if (totals.chars > MAX_TOTAL_SIZE) {
      return {
        error: "Total attachment size exceeds the allowed limit."
      };
    }

    const fileName = String(file.name || `file-${i + 1}`)
      .replace(/[\r\n]+/g, " ")
      .slice(0, 120);

    const fileText = Buffer.from(file.data, "base64")
      .toString("utf8")
      .slice(0, MAX_TEXT_LENGTH);

    contentParts.push(
      `Attached file: ${fileName}\n\n${fileText}`
    );
  }

  if (text) {
    contentParts.push(text);
  } else if (attachments.length > 0) {
    contentParts.push(
      "Please read the attached text file and summarize its important points."
    );
  }

  return {
    content: contentParts.join("\n\n")
  };
}

// --------------------------------------------------
// TERRA AI SYSTEM INSTRUCTIONS
// --------------------------------------------------

const BASE_SYSTEM_INSTRUCTION = `
You are Terra AI, a helpful, friendly and honest AI assistant.

HOW TO ANSWER:

- Give complete, well-organized answers.
- Explain concepts clearly with useful examples.
- Match the answer length to the user's question.
- Answer simple questions directly.
- Use headings, bullet points and numbered steps
  for longer explanations.
- Use tables for comparisons.
- Use code blocks for programming answers.
- If the user greets you, greet them naturally.
- Reply in the language selected by the user.
- Never invent facts.
- If you are uncertain, explain that clearly.
- Keep your answers relevant to the question.

WHEN USERS ATTACH FILES:

- Base answers on the provided file content.
- Consider all provided files together.
- Explain important points clearly.
- Never invent information that is not present.
`.trim();

// --------------------------------------------------
// GROQ CHAT API
// --------------------------------------------------

app.post("/api/chat", async (req, res) => {
  try {
    // Check API key
    if (!GROQ_API_KEY) {
      return res.status(500).json({
        error: "GROQ_API_KEY is missing from environment variables."
      });
    }

    const {
      messages,
      language = "English"
    } = req.body || {};

    // Validate messages
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({
        error: "Please enter a valid message."
      });
    }

    // Keep recent conversation history
    const usableMessages = messages
      .slice(-20)
      .filter(
        (msg) =>
          msg &&
          ["user", "assistant"].includes(msg.role) &&
          (
            (typeof msg.text === "string" &&
              msg.text.trim().length > 0) ||
            (msg.role === "user" &&
              getAttachmentList(msg).length > 0)
          )
      );

    const totals = { chars: 0 };
    const groqMessages = [];

    // Convert frontend messages into Groq format
    for (const msg of usableMessages) {
      const result = buildMessageContent(msg, totals);

      if (result.error) {
        return res.status(400).json({
          error: result.error
        });
      }

      if (result.content && result.content.trim()) {
        groqMessages.push({
          role: msg.role,
          content: result.content
        });
      }
    }

    if (groqMessages.length === 0) {
      return res.status(400).json({
        error: "Message content cannot be empty."
      });
    }

    // Current date
    const today = new Date().toLocaleDateString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric"
    });

    // Build system prompt
    const systemPrompt =
      `${BASE_SYSTEM_INSTRUCTION}\n\n` +
      `Today's date is ${today}.\n` +
      `Selected language: ${language}.`;

    // Groq API endpoint
    const endpoint =
      "https://api.groq.com/openai/v1/chat/completions";

    // Send request to Groq
    const apiResponse = await fetch(endpoint, {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${GROQ_API_KEY}`
      },

      body: JSON.stringify({
        model: GROQ_MODEL,

        messages: [
          {
            role: "system",
            content: systemPrompt
          },
          ...groqMessages
        ],

        temperature: 0.6,
        max_completion_tokens: 4096,
        stream: false
      })
    });

    // Read Groq response
    const data = await apiResponse.json();

    // Handle API errors
    if (!apiResponse.ok) {
      console.error("Groq API error:", data);

      return res.status(apiResponse.status).json({
        error:
          data?.error?.message ||
          "Groq API request failed."
      });
    }

    // Extract AI response
    const replyText =
      data?.choices?.[0]?.message?.content?.trim();

    if (!replyText) {
      return res.status(502).json({
        error: "Terra AI received an empty response."
      });
    }

    // Send response to frontend
    return res.status(200).json({
      reply: replyText
    });

  } catch (error) {
    console.error("Terra AI server error:", error);

    return res.status(500).json({
      error:
        "Something went wrong while connecting to Terra AI. Please try again."
    });
  }
});

// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get("/health", (req, res) => {
  res.status(200).json({
    status: "OK",
    service: "Terra AI Backend",
    provider: "Groq",
    model: GROQ_MODEL
  });
});

// --------------------------------------------------
// FRONTEND FALLBACK
// --------------------------------------------------

app.get("*", (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "index.html"),
    (error) => {
      if (error) {
        res.status(404).json({
          error: "Frontend page not found."
        });
      }
    }
  );
});

// --------------------------------------------------
// ERROR HANDLING
// --------------------------------------------------

app.use((err, req, res, next) => {
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({
      error: "Request is too large."
    });
  }

  if (err instanceof SyntaxError && err.status === 400) {
    return res.status(400).json({
      error: "Invalid JSON request."
    });
  }

  console.error("Server error:", err);

  return res.status(500).json({
    error: "Internal server error."
  });
});

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

app.listen(PORT, () => {
  console.log(`Terra AI server running on port ${PORT}`);
  console.log(`AI Provider: Groq`);
  console.log(`AI Model: ${GROQ_MODEL}`);
});
