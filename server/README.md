# Clipper Download Server

Server kecil pembungkus `yt-dlp` agar Clipper Mobile bisa impor video dari link
(YouTube, TikTok, Facebook, Instagram, dll.).

## Pasang (Ubuntu/Debian)

```bash
sudo apt update && sudo apt install -y nodejs ffmpeg curl
sudo curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
sudo chmod a+rx /usr/local/bin/yt-dlp
yt-dlp --version
```

## Jalankan

```bash
cd server
API_KEY=GantiDenganKunciPanjang PORT=3000 node server.js
```

Agar jalan terus: `npm i -g pm2 && API_KEY=... PORT=3000 pm2 start server.js --name clipper-dl`.

Di aplikasi: ikon server di kartu "Tempel Link Video" → isi alamat
(`http://IP-SERVER:3000`) dan API key yang sama.

## Pengaturan (variabel lingkungan)

| Variabel | Bawaan | Arti |
|---|---|---|
| `API_KEY` | wajib | Kunci akses, minimal 8 karakter |
| `PORT` | 3000 | Port server |
| `MAX_HEIGHT` | 720 | Resolusi maksimal video yang diunduh |
| `MAX_PARALLEL` | 2 | Unduhan bersamaan |
| `MAX_FILE_MB` | 1500 | Batas ukuran file |
| `RETENTION_MIN` | 30 | File dihapus otomatis setelah menit ini |

Perbarui yt-dlp berkala (`sudo yt-dlp -U`) karena situs sering berubah.
Gunakan hanya untuk konten Anda sendiri atau yang berizin.
