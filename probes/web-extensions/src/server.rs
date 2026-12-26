//! The test page for the tabs, and the commands of the probe. Listens on this computer only.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc;
use std::time::Duration;

use tao::event_loop::EventLoopProxy;

use crate::mac::Ask;

const LOGIN_PAGE: &str = include_str!("../login-page.html");

pub fn start(port: u16, main: EventLoopProxy<Ask>) {
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("the port is taken");
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let main = main.clone();
            std::thread::spawn(move || {
                let _ = serve(stream, &main);
            });
        }
    });
}

fn serve(mut stream: TcpStream, main: &EventLoopProxy<Ask>) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let target = line.split(' ').nth(1).unwrap_or("/").to_string();
    let (mut length, mut driver) = (0usize, false);
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 || header.trim().is_empty() {
            break;
        }
        let (name, value) = header.split_once(':').unwrap_or((&header, ""));
        match name.to_ascii_lowercase().as_str() {
            "content-length" => length = value.trim().parse().unwrap_or(0),
            // A page cannot send this header to another origin without being allowed to, so no page drives the probe.
            "x-probe" => driver = true,
            _ => {}
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body)?;

    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    let (kind, content) = if path.starts_with("/login") {
        ("text/html; charset=utf-8", LOGIN_PAGE.as_bytes().to_vec())
    } else if !driver {
        ("text/plain", b"add the header X-Probe: 1".to_vec())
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
