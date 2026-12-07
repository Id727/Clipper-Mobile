import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;

/// Thrown when the download server rejects or fails a job.
class RemoteDownloadException implements Exception {
  final String message;
  RemoteDownloadException(this.message);

  @override
  String toString() => message;
}

/// Result of a finished download.
class RemoteDownloadResult {
  final File file;
  final String title;
  RemoteDownloadResult(this.file, this.title);
}

/// Talks to the Clipper Download Server (see `server/`), which wraps yt-dlp so
/// the app can import videos from YouTube, TikTok, Facebook, Instagram, etc.
class RemoteDownloadService {
  final String baseUrl;
  final String apiKey;

  RemoteDownloadService({required String baseUrl, required this.apiKey})
    : baseUrl = baseUrl.trim().replaceAll(RegExp(r'/+$'), '');

  Map<String, String> get _headers => {
    'x-api-key': apiKey,
    'Content-Type': 'application/json',
  };

  Uri _uri(String path) => Uri.parse('$baseUrl$path');

  String _errorOf(http.Response r) {
    try {
      final body = jsonDecode(utf8.decode(r.bodyBytes));
      if (body is Map && body['error'] != null) return body['error'].toString();
    } catch (_) {}
    return 'Server membalas ${r.statusCode}';
  }

  /// Downloads [videoUrl] through the server into [destFile].
  ///
  /// [onStatus] receives a human readable message, [onProgress] a value 0..1
  /// covering both the server-side download (first half) and the transfer to
  /// the phone (second half).
  Future<RemoteDownloadResult> download(
    String videoUrl,
    File destFile, {
    void Function(String message)? onStatus,
    void Function(double progress)? onProgress,
    Duration timeout = const Duration(minutes: 30),
  }) async {
    if (baseUrl.isEmpty || apiKey.isEmpty) {
      throw RemoteDownloadException('Alamat server atau API key belum diisi');
    }

    onStatus?.call('Menghubungi server...');
    final http.Response create;
    try {
      create = await http
          .post(
            _uri('/jobs'),
            headers: _headers,
            body: jsonEncode({'url': videoUrl}),
          )
          .timeout(const Duration(seconds: 20));
    } on TimeoutException {
      throw RemoteDownloadException('Server tidak merespons');
    } on SocketException {
      throw RemoteDownloadException('Tidak bisa terhubung ke server');
    }
    if (create.statusCode != 202) {
      throw RemoteDownloadException(_errorOf(create));
    }
    final id = (jsonDecode(create.body) as Map)['id'] as String;

    // Poll until the server has finished downloading.
    final deadline = DateTime.now().add(timeout);
    String title = '';
    while (true) {
      if (DateTime.now().isAfter(deadline)) {
        throw RemoteDownloadException('Waktu unduh habis');
      }
      await Future<void>.delayed(const Duration(seconds: 2));
      final r = await http
          .get(_uri('/jobs/$id'), headers: _headers)
          .timeout(const Duration(seconds: 20));
      if (r.statusCode != 200) throw RemoteDownloadException(_errorOf(r));
      final j = jsonDecode(r.body) as Map<String, dynamic>;
      final status = j['status'] as String? ?? '';
      title = (j['title'] as String?) ?? title;
      final p = (j['progress'] as num?)?.toDouble() ?? 0.0;
      if (status == 'error') {
        throw RemoteDownloadException(
          (j['error'] as String?)?.isNotEmpty == true
              ? j['error'] as String
              : 'Server gagal mengunduh video',
        );
      }
      if (status == 'done') break;
      onStatus?.call(
        status == 'queued'
            ? 'Menunggu antrean server...'
            : 'Server mengunduh video (${(p * 100).toInt()}%)',
      );
      onProgress?.call(p * 0.5);
    }

    // Transfer the finished file to the device.
    onStatus?.call('Mengunduh video ke perangkat...');
    final client = http.Client();
    try {
      final req = http.Request('GET', _uri('/jobs/$id/file'))
        ..headers['x-api-key'] = apiKey;
      final resp = await client.send(req);
      if (resp.statusCode != 200) {
        throw RemoteDownloadException('Gagal mengambil file (${resp.statusCode})');
      }
      final total = resp.contentLength ?? 0;
      var received = 0;
      await destFile.parent.create(recursive: true);
      final sink = destFile.openWrite();
      try {
        await for (final chunk in resp.stream) {
          sink.add(chunk);
          received += chunk.length;
          if (total > 0) {
            onProgress?.call(0.5 + 0.5 * (received / total));
            onStatus?.call(
              'Mengunduh ke perangkat (${(received * 100 ~/ total)}%)',
            );
          }
        }
      } finally {
        await sink.close();
      }
    } finally {
      client.close();
    }

    return RemoteDownloadResult(destFile, title);
  }
}
