#import <Vision/Vision.h>
#import <ImageIO/ImageIO.h>

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 2) return 1;
        if (@available(macOS 14.0, *)) {
            NSURL *url = [NSURL fileURLWithPath:@(argv[1])];
            CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
            if (!source) return 1;
            NSDictionary *options = @{
                (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
                (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
                (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @2048
            };
            CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)options);
            CFRelease(source);
            if (!image) return 1;
            uint32_t size[] = { (uint32_t)CGImageGetWidth(image), (uint32_t)CGImageGetHeight(image) };
            VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
            CGImageRelease(image);
            VNGenerateForegroundInstanceMaskRequest *request = [VNGenerateForegroundInstanceMaskRequest new];
            if (![handler performRequests:@[request] error:nil]) return 1;
            VNInstanceMaskObservation *result = request.results.firstObject;
            if (!result.allInstances.count) return 0;
            NSMutableData *data = [NSMutableData dataWithLength:size[0] * size[1]];
            uint8_t *labels = data.mutableBytes;
            NSIndexSet *instances = result.allInstances;
            for (NSUInteger index = instances.firstIndex; index != NSNotFound; index = [instances indexGreaterThanIndex:index]) {
                CVPixelBufferRef mask = [result generateScaledMaskForImageForInstances:[NSIndexSet indexSetWithIndex:index]
                    fromRequestHandler:handler error:nil];
                if (!mask || CVPixelBufferGetWidth(mask) != size[0] || CVPixelBufferGetHeight(mask) != size[1]
                    || CVPixelBufferGetPixelFormatType(mask) != kCVPixelFormatType_OneComponent32Float
                    || CVPixelBufferLockBaseAddress(mask, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) return 1;
                for (size_t row = 0; row < size[1]; row++) {
                    float *values = (float *)((uint8_t *)CVPixelBufferGetBaseAddress(mask) + row * CVPixelBufferGetBytesPerRow(mask));
                    for (size_t column = 0; column < size[0]; column++) {
                        if (values[column] >= 0.5f) labels[row * size[0] + column] = index;
                    }
                }
                CVPixelBufferUnlockBaseAddress(mask, kCVPixelBufferLock_ReadOnly);
                CVPixelBufferRelease(mask);
            }
            fwrite(size, sizeof(size), 1, stdout);
            fwrite(labels, 1, data.length, stdout);
        }
        return 0;
    }
}
