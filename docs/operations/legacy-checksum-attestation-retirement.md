# Stilllegung des einmaligen Legacy-Prüfsummenpfads

## Originalnachweis (27.10.2026)

Die einmalige Nachregistrierung ist abgeschlossen. Dies ist kein neuer Auftrag,
kein neuer produktiver Datenbanktest und keine aktuelle Schema-Freigabe.

- [Planlauf 40469471436](https://github.com/oemercam/binso-one/actions/runs/40469471436)
  und [Ausführung 40469845844](https://github.com/oemercam/binso-one/actions/runs/40469845844):
  beide Jobs erfolgreich, einschliesslich Entfernen der temporären Runner-Firewallregel.
- Exakte Quelle: `ebd01ef7d0ade9c12b06ba22359dd46d3ec9fcf7`.
- Originalartefakte 12718111867 (Plan) und 12718495602 (Plan und Receipt);
  ZIP SHA256 `0dd97f7a5f24a30f2387b92c9bdb19df856d38d73509716982dd9c0bce564283` /
  `6841c459c9260cc4e0c81faf56d9f80c95d5e34ac36c43116b56f1af8f4f6e4f`.
- Beide Archive am 02.01.2027 heruntergeladen und gegen GitHubs Digests geprüft.
  Plan bytegleich, SHA256 `789fef2b05b3436902feeae3c72ad6de1d6a440b484f21ac165c479383ff543b`
  stimmt mit Transaktionsquittung; 110 Zeilen vor/nach, exakt 16 genehmigte
  NULL-Prüfsummen ergänzt, 0 NULL nachher, sämtliche übrigen Prüfsummen und
  Zeitstempel unverändert. Commit-Zeit laut Receipt: 2026-10-27T07:55:11.478Z.
- Originale Artefakt-Ablaufzeiten: 25.01.2027; die Nachweislinks und Prüfsummen
  bleiben hier erhalten. Keine erneute Datenänderung erforderlich.

Die ursprünglichen Quell-/Schema-Attestierungen sind keine historischen
Beweise für die damals ausgeführten SQL-Bytes. Die gespeicherte historische
Implementierung und lokalen adversarialen Tests bleiben erhalten.
Der ursprüngliche Workflow und die Firewall-Helfer bleiben in der Git-Historie,
werden aber nicht mehr als ausführbare aktive Dateien benötigt.

## Betriebs- und Berechtigungsgrenze

Reguläre Migrationen verwenden den bestehenden privaten Azure-Migrationsslot.
Die One-Release-WIF und der genaue private End-to-End-Nachweis müssen vor der
geschützten Produktionsumschaltung vollständig geprüft werden. Dieses Delta
ist ausschliesslich ein Kandidat; keine aktive GitHub-Workflow-Deaktivierung,
keine Rollenänderung, keine Netz- oder Datenbankänderung.

Die direkte Contributor-Zuweisung für `github-binso-admin-prod` auf
`rg-binso-admin-prod` umfasst auch den gemeinsam genutzten PostgreSQL-Server,
dessen privates Netzwerk und Monitoring. Der entfallene einmalige Workflow ist
ein belegter Teil der Abhängigkeitsbereinigung, **nicht** die Freigabe zur
sofortigen Entziehung der Rolle. Backup-Metadaten- und weitere bestehende
Release-/Wartungsabhängigkeiten separat migrieren, konkrete Identity-/Scope-
Zuordnung verifizieren und die alte Rolle erst nach geschützter Ersatzabnahme
und separater Freigabe entfernen. Niemals öffentlichen DB-Zugriff aktivieren.
