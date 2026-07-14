const express = require('express');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3000;
const app = express();

// Serve the static frontend
app.use(express.static(__dirname));
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Start Server and SSH Tunnel (Serveo)
const server = app.listen(PORT, () => {
  console.log('\n=============================================================');
  console.log('🚀 GuardDrive Web App Server successfully started.');
  console.log(`🔗 Local Link: http://localhost:${PORT}`);
  console.log('=============================================================\n');

  console.log('📡 Generating public sharing link using Serveo Tunnel...');
  
  // Spawn SSH process to create a secure tunnel via serveo.net
  const ssh = spawn('ssh', [
    '-o', 'StrictHostKeyChecking=no',
    '-R', '80:localhost:3000',
    'serveo.net'
  ]);

  ssh.stdout.on('data', (data) => {
    const output = data.toString().trim();
    if (output.includes('serveo.net') || output.includes('serveousercontent.com')) {
      console.log('\n=============================================================');
      console.log('🎉 PUBLIC LINK GENERATED SUCCESSFULLY!');
      console.log('=============================================================');
      console.log(`\n👉 Send this link to the software house:\n`);
      
      // Extract links
      const lines = output.split('\n');
      lines.forEach(line => {
        if (line.includes('https://') || line.includes('http://') || line.includes('Forwarding')) {
          console.log(`   ${line.trim()}`);
        }
      });
      console.log('\n-------------------------------------------------------------');
      console.log('💡 Note: This link has NO password. They can access it directly!');
      console.log('💡 Keep this terminal window open while they are testing.');
      console.log('=============================================================\n');
    }
  });

  ssh.stderr.on('data', (data) => {
    const output = data.toString().trim();
    if (output.includes('Forwarding')) {
      console.log('\n=============================================================');
      console.log('🎉 PUBLIC LINK GENERATED SUCCESSFULLY!');
      console.log('=============================================================');
      console.log(`\n👉 Send this link to the software house:\n`);
      console.log(`   ${output}`);
      console.log('\n-------------------------------------------------------------');
      console.log('💡 Note: This link has NO password. They can access it directly!');
      console.log('💡 Keep this terminal window open while they are testing.');
      console.log('=============================================================\n');
    }
  });

  ssh.on('close', (code) => {
    console.log(`[SSH] Tunnel connection closed with code ${code}.`);
  });
});
