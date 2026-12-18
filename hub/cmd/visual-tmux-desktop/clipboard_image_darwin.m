//go:build desktop && darwin

#import <Cocoa/Cocoa.h>
#include <stdlib.h>
#include <string.h>

static const NSUInteger kMaxClipboardImageBytes = 20 * 1024 * 1024;

static NSData *vtcEncodeImageAsPNG(NSImage *image) {
    if (!image) return nil;
    NSData *tiff = [image TIFFRepresentation];
    if (!tiff) return nil;
    NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:tiff];
    if (!rep) return nil;
    return [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
}

int vtcReadClipboardImagePNG(void **outBuf, int *outLen) {
    if (!outBuf || !outLen) return 0;
    *outBuf = NULL;
    *outLen = 0;

    @autoreleasepool {
        NSPasteboard *pb = [NSPasteboard generalPasteboard];
        if (!pb) return 0;

        NSData *png = [pb dataForType:NSPasteboardTypePNG];
        if (!png) {
            NSArray *images = [pb readObjectsForClasses:@[[NSImage class]] options:nil];
            if (images.count > 0) {
                png = vtcEncodeImageAsPNG(images[0]);
            }
        }
        if (!png) {
            NSArray *urls = [pb readObjectsForClasses:@[[NSURL class]]
                options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
            for (NSURL *url in urls) {
                NSString *ext = url.pathExtension.lowercaseString;
                if ([ext isEqualToString:@"png"] || [ext isEqualToString:@"jpg"] ||
                    [ext isEqualToString:@"jpeg"] || [ext isEqualToString:@"webp"] ||
                    [ext isEqualToString:@"gif"] || [ext isEqualToString:@"tiff"] ||
                    [ext isEqualToString:@"tif"]) {
                    NSImage *img = [[NSImage alloc] initWithContentsOfURL:url];
                    png = vtcEncodeImageAsPNG(img);
                    if (png) break;
                }
            }
        }

        if (!png || png.length == 0 || png.length > kMaxClipboardImageBytes) {
            return 0;
        }
        void *buf = malloc((size_t)png.length);
        if (!buf) return 0;
        memcpy(buf, png.bytes, (size_t)png.length);
        *outBuf = buf;
        *outLen = (int)png.length;
        return 1;
    }
}
