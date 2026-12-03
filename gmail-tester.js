const gmail = require("./gmail");
const tokenStore = require("./token-store");

const CHECK_INBOX_DEFAULTS = {
  wait_time_sec: 30,
  max_wait_time_sec: 30,
  include_body: false,
  label: "INBOX"
};

function _get_header(name, headers) {
  const found = headers.find(h => h.name === name);
  return found && found.value;
}

function _split_addresses(value) {
  if (!value) {
    return [];
  }
  const addresses = [];
  let current = "";
  let in_quotes = false;
  let in_angle = false;
  let escaped = false;
  for (const char of value) {
    if (escaped) {
      escaped = false;
    } else if (char === "\\" && in_quotes) {
      escaped = true;
    } else if (char === "\"" && !in_angle) {
      in_quotes = !in_quotes;
    } else if (char === "<" && !in_quotes) {
      in_angle = true;
    } else if (char === ">" && !in_quotes) {
      in_angle = false;
    } else if (char === "," && !in_quotes && !in_angle) {
      addresses.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  addresses.push(current);
  return addresses.map(address => address.trim()).filter(Boolean);
}

function _to_epoch(name, value) {
  const date = new Date(value);
  if (isNaN(date.getTime())) {
    throw new TypeError(
      `[gmail-tester] Invalid "${name}" option: expected a valid date, got ${value}`
    );
  }
  return Math.round(date.getTime() / 1000);
}

function _init_query(options) {
  const { to, from, subject, before, after } = options;
  let query = "";
  if (to) {
    query += `to:"${String(to).replace(/"/g, "")}" `;
  }
  if (from) {
    query += `from:"${String(from).replace(/"/g, "")}" `;
  }
  if (subject) {
    query += `subject:(${String(subject).replace(/[()]/g, " ")}) `;
  }
  if (after) {
    const after_epoch = _to_epoch("after", after);
    query += `after:${after_epoch} `;
  }
  if (before) {
    const before_epoch = _to_epoch("before", before);
    query += `before:${before_epoch} `;
  }
  query = query.trim();
  return query;
}

async function _get_recent_email(credentials, token, options = {}, port = 32019) {
  const emails = [];

  const query = _init_query(options);
  // Load client secrets from a local file.
  const oAuth2Client = await gmail.authorize(credentials, token, port);
  const gmail_emails = await gmail.get_recent_email(
    oAuth2Client,
    query,
    options.label
  );
  for (const gmail_email of gmail_emails) {
    const email = {
      from: _get_header("From", gmail_email.payload.headers) || "",
      subject: _get_header("Subject", gmail_email.payload.headers) || "",
      receiver: _get_header("Delivered-To", gmail_email.payload.headers) || "",
      recipients: _split_addresses(
        _get_header("To", gmail_email.payload.headers)
      ),
      cc: _get_header("Cc", gmail_email.payload.headers),
      date: new Date(+gmail_email["internalDate"])
    };
    if (options.include_body) {
      let email_body = {
        html: "",
        text: ""
      };
      const { body } = gmail_email.payload;
      if (body.size) {
        switch (gmail_email.payload.mimeType) {
          case "text/html":
            email_body.html = Buffer.from(body.data, "base64").toString("utf8");
            break;
          case "text/plain":
          default:
            email_body.text = Buffer.from(body.data, "base64").toString("utf8");
            break;
        }
      } else {
        let parts = [...(gmail_email.payload.parts || [])];
        while (parts.length) {
          let part = parts.shift();

          if (part.parts) {
            parts = parts.concat(part.parts);
          }
          
          if (!part.body.data) {
            // body part could be an attachment of type text/plain or text/html
            // and the parsing code below will break, hence skipping here
            continue;
          }

          if (part.mimeType === "text/plain") {
            email_body.text = Buffer.from(part.body.data, "base64").toString(
              "utf8"
            );
          } else if (part.mimeType === "text/html") {
            email_body.html = Buffer.from(part.body.data, "base64").toString(
              "utf8"
            );
          }
        }
      }

      email.body = email_body;
    }

    if (options.include_attachments) {
      email.attachments = await gmail.get_email_attachments(
        oAuth2Client,
        gmail_email
      );
    }
    emails.push(email);
  }
  return emails;
}

async function __check_inbox(credentials, token, options = {}, port = 32019) {
  const { subject, from, to, wait_time_sec, max_wait_time_sec } = options;
  try {
    console.log(
      `[gmail] Checking for message from '${from}', to: ${to}, contains '${subject}' in subject...`
    );
    const deadline = Date.now() + max_wait_time_sec * 1000;
    for (;;) {
      const emails = await _get_recent_email(
        credentials,
        token,
        options,
        port
      );
      if (emails.length > 0) {
        console.log(`[gmail] Found!`);
        return emails;
      }
      const remaining_ms = deadline - Date.now();
      if (remaining_ms <= 0) {
        console.log("[gmail] Maximum waiting time exceeded!");
        return null;
      }
      const delay_ms = Math.min(wait_time_sec * 1000, remaining_ms);
      console.log(
        `[gmail] Message not found. Waiting ${delay_ms / 1000} seconds...`
      );
      await new Promise(resolve => setTimeout(resolve, delay_ms));
    }
  } catch (err) {
    console.log("[gmail] Error:", err);
    throw err;
  }
}

/**
 * Poll inbox.
 *
 * @param {string | Object} credentials - Path to credentials json file or credentials Object.
 * @param {string | Object} token - Path to token json file or token Object.
 * @param {CheckInboxOptions} [options]
 * @param {boolean} [options.include_body] - Set to `true` to fetch decoded email bodies.
 * @param {string} [options.from] - Filter on the email address of the sender.
 * @param {string} [options.to] - Filter on the email address of the receiver.
 * @param {string} [options.subject] - Filter on the subject of the email.
 * @param {Date} [options.before] - Date. Filter messages received _before_ the specified date.
 * @param {Date} [options.after] - Date. Filter messages received _after_ the specified date.
 * @param {number} [options.wait_time_sec] - Interval between inbox checks (in seconds). Default: 30 seconds.
 * @param {number} [options.max_wait_time_sec] - Maximum wait time (in seconds). When reached and the email was not found, resolves to `null`; the last check happens at the deadline. Default: 30 seconds.
 * @param {string} [options.label] - String. The default label is 'INBOX', but can be changed to 'SPAM', 'TRASH' or a custom label. For a full list of built-in labels, see https://developers.google.com/gmail/api/guides/labels?hl=en
 * @param {number} [port] - Optional port option, in case the default port (32019) is unavailable.
 * @returns {Promise<Object[]|null>} Found emails, or `null` when nothing was found before the deadline.
 */
async function check_inbox(credentials, token, options = {}, port = 32019) {
  if (typeof options !== "object") {
    throw new TypeError(
      "[gmail-tester] This functionality is obsolete! Please pass all params of check_inbox() in options object."
    );
  }
  // Fill in any option the caller left out; a missing wait_time_sec/max_wait_time_sec used to poll forever (#127)
  const defined_options = Object.fromEntries(
    Object.entries(options || {}).filter(([, value]) => value !== undefined)
  );
  const merged_options = { ...CHECK_INBOX_DEFAULTS, ...defined_options };
  merged_options.wait_time_sec = Number(merged_options.wait_time_sec);
  merged_options.max_wait_time_sec = Number(merged_options.max_wait_time_sec);
  if (
    !Number.isFinite(merged_options.wait_time_sec) ||
    merged_options.wait_time_sec <= 0
  ) {
    throw new TypeError(
      `[gmail-tester] Invalid "wait_time_sec" option: expected a number greater than 0, got ${defined_options.wait_time_sec}`
    );
  }
  if (
    !Number.isFinite(merged_options.max_wait_time_sec) ||
    merged_options.max_wait_time_sec < 0
  ) {
    throw new TypeError(
      `[gmail-tester] Invalid "max_wait_time_sec" option: expected a number of at least 0, got ${defined_options.max_wait_time_sec}`
    );
  }
  return __check_inbox(credentials, token, merged_options, port);
}

/**
 * Get an array of messages
 *
 * @param {string | Object} credentials - Path to credentials json file or credentials Object.
 * @param {string | Object} token - Path to token json file or token Object.
 * @param {GetMessagesOptions} options
 * @param {boolean} options.include_body - Return message body string.
 * @param {string} options.from - Filter on the email address of the sender.
 * @param {string} options.to - Filter on the email address of the receiver.
 * @param {string} options.subject - Filter on the subject of the email.
 * @param {Object} options.before - Date. Filter messages received _before_ the specified date.
 * @param {Object} options.after - Date. Filter messages received _after_ the specified date.
 * @param {number} [port] - Optional port option, in case the default port (32019) is unavailable. 
 */
async function get_messages(credentials, token, options, port = 32019) {
  try {
    return await _get_recent_email(credentials, token, options, port);
  } catch (err) {
    console.log("[gmail] Error:", err);
    throw err;
  }
}

/**
 * Refreshes Access Token
 *
 * @param {string | Object} credentials - Path to credentials json file or credentials Object.
 * @param {string | Object} token - Path to token json file or token Object.
 * @param {number} [port] - Optional port option, in case the default port (32019) is unavailable. 
 */
async function refresh_access_token(credentials, token, port = 32019) {
  const oAuth2Client = await gmail.authorize(credentials, token, port);
  const refresh_token_result = await oAuth2Client.refreshToken(
    oAuth2Client.credentials.refresh_token
  );
  if (refresh_token_result && refresh_token_result.tokens) {
    const new_token = tokenStore.get(token);
    if (refresh_token_result.tokens.access_token) {
      new_token.access_token = refresh_token_result.tokens.access_token;
    }
    if (refresh_token_result.tokens.refresh_token) {
      new_token.refresh_token = refresh_token_result.tokens.refresh_token;
    }
    if (refresh_token_result.tokens.expiry_date) {
      new_token.expiry_date = refresh_token_result.tokens.expiry_date;
    }
    tokenStore.store(new_token, token);
  } else {
    throw new Error(
      `Refresh access token failed! Respose: ${JSON.stringify(
        refresh_token_result
      )}`
    );
  }
}

module.exports = {
  check_inbox,
  get_messages,
  refresh_access_token
};
