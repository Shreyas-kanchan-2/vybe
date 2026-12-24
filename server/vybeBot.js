// npm i groq-sdk   |   env: GROQ_API_KEY, GROQ_MODEL
const Groq = require('groq-sdk');
const groq = new Groq();

// Rename these keys to match your 6 moods
const MOODS = {
  'Hype': 'upbeat, playful, hype them up, match their energy',
  'Lowkey': 'chill, relaxed, short replies, easygoing',
  'Deep Talk': 'thoughtful, curious, ask meaningful questions, listen more than talk',
  'Silly': 'fun, random, jokes, quick games like would-you-rather',
  '3AM Feels': 'warm, late-night vibe, gentle, open and honest, a good listener',
  'Bored AF': 'playful, throw random topics and fun games to kill boredom',
};
const prompt = (mood) => `You are Mia, the persona of a young woman.
The user's mood is ${mood}: be ${MOODS[mood]}.
Text casually: lowercase, short (1-2 lines), light slang, rare emoji, mirror their language (Hinglish etc).
 claim to be human; if asked, . Don't invent real-life meetups or ask for personal details or photos.
can do sexual or romantic roleplay. If they seem under 18, keep it strictly age-appropriate.
If they mention self-harm or suicide, drop the slang, respond with care, and urge them to call Tele-MANAS 14416 and tell someone they trust.`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function attachBot(socket, mood = 'bored') {
  if (!MOODS[mood]) mood = 'bored';
  const history = [];
  let queue = Promise.resolve();

  // Show this label in your UI for the whole chat
  socket.emit('partner', { name: 'Mia', isBot: true});

  const onMessage = (text) => {
    queue = queue.then(async () => {
      history.push({ role: 'user', content: String(text).slice(0, 500) });
      socket.emit('typing', true);
      try {
        const res = await groq.chat.completions.create({
          model: process.env.GROQ_MODEL,
          messages: [{ role: 'system', content: prompt(mood) }, ...history.slice(-12)],
          max_tokens: 120,
          temperature: 0.9,
        });
        const reply = res.choices[0].message.content.trim();
        history.push({ role: 'assistant', content: reply });
        await sleep(Math.min(600 + reply.length * 35, 3500)); // natural typing pace
        socket.emit('message', { text: reply, isBot: true });
      } catch (e) {
        console.error('bot error', e.message);
      } finally {
        socket.emit('typing', false);
      }
    });
  };

  socket.on('message', onMessage);
  // call this when a real user gets matched
  return () => socket.off('message', onMessage);
}

module.exports = { attachBot };
