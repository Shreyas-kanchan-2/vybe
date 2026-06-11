// mailer.js — Vybe Email Service using Resend REST API
const crypto = require('crypto');

/**
 * Sends a premium HTML verification email to the user using the Resend REST API.
 * Falls back to simulation mode if RESEND_API_KEY is not defined.
 * 
 * @param {string} email - Recipient email address
 * @param {string} name - Recipient display name
 * @param {string} verificationUrl - Verification link for the user
 * @returns {Promise<Object>} Resend API response metadata
 */
async function sendVerificationEmail(email, name, verificationUrl) {
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    console.warn('\n⚠️  [Mailer Warning]: RESEND_API_KEY is not configured.');
    console.log('========================================================================');
    console.log(`📧 [EMAIL VERIFICATION SIMULATED]`);
    console.log(`To: ${email}`);
    console.log(`Recipient Name: ${name}`);
    console.log(`Verify Link: ${verificationUrl}`);
    console.log('========================================================================\n');
    return { simulated: true, messageId: 'simulated_' + crypto.randomUUID() };
  }

  const emailHtmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Verify your VYBE Account</title>
  <style>
    body {
      background-color: #080808;
      color: #f5f5f0;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      margin: 0;
      padding: 40px 20px;
      -webkit-font-smoothing: antialiased;
    }
    .wrapper {
      width: 100%;
      table-layout: fixed;
      background-color: #080808;
      padding-bottom: 40px;
    }
    .container {
      background-color: #111111;
      border: 1px solid #222222;
      border-radius: 24px;
      margin: 0 auto;
      max-width: 480px;
      padding: 40px;
      text-align: center;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.8);
    }
    .logo {
      color: #caff00;
      font-size: 32px;
      font-weight: 800;
      letter-spacing: 4px;
      margin-bottom: 24px;
      text-transform: uppercase;
    }
    h1 {
      color: #ffffff;
      font-size: 24px;
      font-weight: 700;
      margin-top: 0;
      margin-bottom: 16px;
    }
    p {
      color: #a0a09a;
      font-size: 15px;
      line-height: 1.6;
      margin-top: 0;
      margin-bottom: 32px;
      text-align: center;
    }
    .btn-container {
      margin-bottom: 32px;
    }
    .btn {
      background-color: #caff00;
      border-radius: 100px;
      color: #000000 !important;
      display: inline-block;
      font-size: 15px;
      font-weight: 700;
      padding: 14px 36px;
      text-decoration: none;
      text-align: center;
    }
    .divider {
      border-top: 1px solid #222222;
      margin: 32px 0 24px 0;
    }
    .footer {
      color: #555550;
      font-size: 12px;
      line-height: 1.5;
    }
    .footer a {
      color: #a0a09a;
      text-decoration: none;
    }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="container">
      <div class="logo">VYBE</div>
      <h1>Verify your email</h1>
      <p>Hey ${name}, welcome to Vybe! Please verify your email address to active your account and start connecting with Vhomies.</p>
      <div class="btn-container">
        <a href="${verificationUrl}" target="_blank" class="btn">Verify Email</a>
      </div>
      <p style="font-size: 12px; color: #555550; margin-bottom: 0; word-break: break-all;">
        Or copy and paste this URL into your browser:<br>
        <a href="${verificationUrl}" target="_blank" style="color: #caff00; text-decoration: underline;">${verificationUrl}</a>
      </p>
      <div class="divider"></div>
      <div class="footer">
        You received this email because you signed up for an account on Vybe.<br>
        If you did not make this request, you can safely ignore this email.<br>
        <br>
        &copy; 2026 Vybe. All rights reserved.
      </div>
    </div>
  </div>
</body>
</html>
  `;

  console.log(`[Resend] Initiating email delivery to ${email} using Resend API...`);

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: 'Vybe <noreply@vybeconnect.in>',
      to: [email],
      subject: 'Verify your Vybe Account',
      html: emailHtmlContent,
    }),
  });

  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({}));
    throw new Error(`Resend API Error: ${response.statusText} (${response.status}) - ${JSON.stringify(errorBody)}`);
  }

  const data = await response.json();
  console.log(`[Resend] Email sent successfully to ${email}. ID: ${data.id}`);
  return data;
}

module.exports = {
  sendVerificationEmail
};
