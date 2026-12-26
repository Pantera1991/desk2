//! The test page for the tabs, and the commands of the probe. Listens on this computer only.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, mpsc};
use std::time::Duration;

use tao::event_loop::EventLoopProxy;

use crate::mac::Ask;

/// Who may come in.
struct Door {
    hosts: [String; 2],
    key: String,
}

const LOGIN_PAGE: &str = include_str!("../login-page.html");

/// Gives back the key that every command must carry, new for each run.
pub fn start(port: u16, main: EventLoopProxy<Ask>) -> String {
    let mut random = [0u8; 16];
    std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut random)).expect("random bytes");
    let key: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let door = Arc::new(Door { hosts: [format!("127.0.0.1:{port}"), format!("localhost:{port}")], key: key.clone() });
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("the port is taken");
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let (main, door) = (main.clone(), door.clone());
            std::thread::spawn(move || {
                let _ = serve(stream, &main, &door);
            });
        }
    });
    key
}

fn serve(mut stream: TcpStream, main: &EventLoopProxy<Ask>, door: &Door) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let target = line.split(' ').nth(1).unwrap_or("/").to_string();
    let (mut length, mut driver, mut known_host) = (0usize, false, false);
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 || header.trim().is_empty() {
            break;
        }
        let (name, value) = header.split_once(':').unwrap_or((&header, ""));
        match name.to_ascii_lowercase().as_str() {
            "content-length" => length = value.trim().parse().unwrap_or(0),
            // Another name that leads here (DNS rebinding) would make a foreign page an own page of the probe.
            "host" => known_host = door.hosts.iter().any(|h| h == value.trim()),
            // Neither a page nor the extension under test knows the key, so they cannot drive the probe.
            "x-probe" => driver = value.trim() == door.key,
            _ => {}
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body)?;

    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    let (kind, content) = if !known_host {
        ("text/plain", b"unknown host".to_vec())
    } else if path.starts_with("/login") {
        ("text/html; charset=utf-8", LOGIN_PAGE.as_bytes().to_vec())
    } else if !driver {
        ("text/plain", b"add the header X-Probe with the key from the first line of the output".to_vec())
    } else {
        let (answer, answered) = mpsc::channel();
        let ask = Ask {
            path: path.to_string(),
            query: query.split('&').filter_map(|p| p.split_once('=')).map(|(k, v)| (k.into(), decode(v))).collect(),
            body: String::from_utf8_lossy(&body).into_owned(),
            answer,
        };
        let content = match main.send_event(ask) {
            Ok(()) => answered.recv_timeout(Duration::from_secs(30)).unwrap_or_else(|_| b"no answer in 30 s".to_vec()),
            Err(_) => b"the probe is closing".to_vec(),
        };
        ("text/plain; charset=utf-8", content)
    };
    write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", content.len())?;
    stream.write_all(&content)
}

fn decode(value: &str) -> String {
    let mut out = Vec::new();
    let mut bytes = value.bytes();
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let hex: String = bytes.by_ref().take(2).map(char::from).collect();
            out.push(u8::from_str_radix(&hex, 16).unwrap_or(b'?'));
        } else {
            out.push(b);
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}
