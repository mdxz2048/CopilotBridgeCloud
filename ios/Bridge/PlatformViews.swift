import SwiftUI
import VisionKit
import UIKit

struct ProjectBrowser: View {
    let target: Target
    let download: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var folders: [String] = []
    @State private var entries: [FileEntry] = []
    @State private var failure = ""
    @State private var loading = true
    private var path: String { folders.joined(separator: "/") }
    var body: some View {
        NavigationStack {
            List {
                if !folders.isEmpty {
                    Button("上一级", systemImage: "arrow.up.left") { folders.removeLast() }
                }
                if loading { ProgressView() }
                else if !failure.isEmpty { Text(failure).foregroundStyle(.secondary) }
                else if entries.isEmpty { Text("此文件夹为空").foregroundStyle(.secondary) }
                ForEach(entries) { entry in
                    Button(entry.name, systemImage: entry.directory ? "folder" : "arrow.down.circle") {
                        if entry.directory { folders.append(entry.name) }
                        else { download((folders + [entry.name]).joined(separator: "/")) }
                    }
                }
            }.navigationTitle(folders.last ?? target.project.name)
                .toolbar { Button("完成") { dismiss() } }
                .task(id: path) {
                    loading = true
                    entries = []
                    failure = ""
                    defer { if !Task.isCancelled { loading = false } }
                    do {
                        let list: [FileEntry] = try await Remote.live.command(target, ["kind": "files", "folder": path])
                        try Task.checkCancellation()
                        entries = list
                    } catch { if !Task.isCancelled { failure = error.localizedDescription } }
                }
        }
    }
}

struct Scanner: UIViewControllerRepresentable {
    let scanned: (String) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(scanned) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let controller = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
            recognizesMultipleItems: false, isGuidanceEnabled: true, isHighlightingEnabled: true)
        controller.delegate = context.coordinator
        try? controller.startScanning()
        return controller
    }
    func updateUIViewController(_ uiViewController: DataScannerViewController, context: Context) {}
    static func dismantleUIViewController(_ uiViewController: DataScannerViewController, coordinator: Coordinator) {
        uiViewController.stopScanning()
    }
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let scanned: (String) -> Void
        private var complete = false
        init(_ scanned: @escaping (String) -> Void) { self.scanned = scanned }
        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
                         allItems: [RecognizedItem]) {
            for item in addedItems {
                if !complete, case .barcode(let barcode) = item, let value = barcode.payloadStringValue {
                    complete = true
                    dataScanner.stopScanning()
                    scanned(value)
                }
            }
        }
    }
}

struct Camera: UIViewControllerRepresentable {
    let result: (UIImage?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(result) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}
    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let result: (UIImage?) -> Void
        init(_ result: @escaping (UIImage?) -> Void) { self.result = result }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { result(nil) }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            result(info[.originalImage] as? UIImage)
        }
    }
}

struct ShareSheet: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }
    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}
