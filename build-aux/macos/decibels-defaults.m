/*
 * decibels-defaults: LaunchServices helper bundled with Decibels.
 *
 * macOS 26.4 and later require user confirmation before an application can
 * become the default handler for a file type.  The helper therefore goes
 * through NSWorkspace's documented consent API and waits for the answer
 * instead of silently writing to the LaunchServices database.
 *
 * Commands print one tab-separated line per extension so the caller does not
 * need to parse localized messages.
 */

#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

/* The system confirmation panel is answered by the user, so allow enough time
 * for them to notice it.  The application runs this helper asynchronously. */
static const NSTimeInterval kConsentTimeout = 120.0;

static void
print_usage (FILE *stream)
{
  fprintf (stream,
           "usage: decibels-defaults <command> [arguments]\n"
           "\n"
           "Commands:\n"
           "  list <extension>...               Show the content type and current handler.\n"
           "  set <bundle-id> <extension>...    Ask macOS to make the bundle the default handler.\n"
           "  reset <bundle-id> <extension>...  Restore the most suitable other handler.\n"
           "  check <bundle-id> <extension>...  Succeed when the bundle handles every extension.\n"
           );
}

static NSString *
content_type_for_extension (NSString *extension)
{
  UTType *type = [UTType typeWithFilenameExtension:extension];

  return type.identifier;
}

static NSString *
current_handler_for_content_type (NSString *content_type)
{
  CFStringRef handler;

  handler = LSCopyDefaultRoleHandlerForContentType ((__bridge CFStringRef) content_type,
                                                    kLSRolesAll);
  if (handler == NULL)
    handler = LSCopyDefaultRoleHandlerForContentType ((__bridge CFStringRef) content_type,
                                                      kLSRolesViewer);
  if (handler == NULL)
    return nil;

  return (__bridge_transfer NSString *) handler;
}

static BOOL
set_handler_with_consent (UTType    *type,
                          NSString  *bundle_identifier,
                          NSError  **error)
{
  NSURL *application_url = [[NSWorkspace sharedWorkspace]
                             URLForApplicationWithBundleIdentifier:bundle_identifier];

  if (application_url == nil)
    {
      if (error)
        *error = [NSError errorWithDomain:@"org.gnome.Decibels.Defaults"
                                     code:2
                                 userInfo:@{ NSLocalizedDescriptionKey:
                                               @"The application is not registered with LaunchServices." }];
      return NO;
    }

  dispatch_semaphore_t semaphore = dispatch_semaphore_create (0);
  __block NSError *completion_error = nil;

  [[NSWorkspace sharedWorkspace] setDefaultApplicationAtURL:application_url
                                          toOpenContentType:type
                                        completionHandler:^(NSError *system_error) {
    completion_error = system_error;
    dispatch_semaphore_signal (semaphore);
  }];

  dispatch_time_t deadline = dispatch_time (DISPATCH_TIME_NOW,
                                            (int64_t) (kConsentTimeout * NSEC_PER_SEC));
  if (dispatch_semaphore_wait (semaphore, deadline) != 0)
    {
      if (error)
        *error = [NSError errorWithDomain:@"org.gnome.Decibels.Defaults"
                                     code:1
                                 userInfo:@{ NSLocalizedDescriptionKey:
                                               @"Timed out waiting for the macOS confirmation." }];
      return NO;
    }

  if (completion_error != nil)
    {
      if (error)
        *error = completion_error;
      return NO;
    }

  return YES;
}

static NSString *
fallback_bundle_identifier (UTType   *type,
                            NSString *excluded_bundle_identifier)
{
  NSArray<NSURL *> *applications =
    [[NSWorkspace sharedWorkspace] URLsForApplicationsToOpenContentType:type];

  for (NSURL *url in applications)
    {
      NSString *identifier = [NSBundle bundleWithURL:url].bundleIdentifier;

      if (identifier.length > 0 &&
          ![identifier isEqualToString:excluded_bundle_identifier])
        return identifier;
    }

  return nil;
}

int
main (int   argc,
      const char *argv[])
{
  @autoreleasepool
    {
      if (argc < 2)
        {
          print_usage (stderr);
          return 2;
        }

      NSString *command = [NSString stringWithUTF8String:argv[1]];

      if ([command isEqualToString:@"read-theme"])
        {
          NSString *style = [[NSUserDefaults standardUserDefaults]
                              stringForKey:@"AppleInterfaceStyle"];

          printf ("%s\n", [style isEqualToString:@"Dark"] ? "dark" : "light");
          return 0;
        }

      if ([command isEqualToString:@"list"])
        {
          if (argc < 3)
            {
              print_usage (stderr);
              return 2;
            }

          BOOL ok = YES;

          for (int i = 2; i < argc; i++)
            {
              NSString *extension = [NSString stringWithUTF8String:argv[i]];
              NSString *content_type = content_type_for_extension (extension);

              if (content_type == nil)
                {
                  printf ("%s\t-\t-\n", extension.UTF8String);
                  ok = NO;
                  continue;
                }

              NSString *handler = current_handler_for_content_type (content_type) ?: @"-";

              printf ("%s\t%s\t%s\n",
                      extension.UTF8String,
                      content_type.UTF8String,
                      handler.UTF8String);
            }

          return ok ? 0 : 1;
        }

      if ([command isEqualToString:@"set"])
        {
          if (argc < 4)
            {
              print_usage (stderr);
              return 2;
            }

          NSString *bundle_identifier = [NSString stringWithUTF8String:argv[2]];

          for (int i = 3; i < argc; i++)
            {
              NSString *extension = [NSString stringWithUTF8String:argv[i]];
              NSString *content_type = content_type_for_extension (extension);
              UTType *type = content_type ? [UTType typeWithIdentifier:content_type] : nil;

              if (type == nil)
                {
                  fprintf (stderr, "%s\terror: unknown content type\n", extension.UTF8String);
                  return 1;
                }

              NSString *current = current_handler_for_content_type (content_type);
              if ([current isEqualToString:bundle_identifier])
                {
                  printf ("%s\tunchanged\n", extension.UTF8String);
                  continue;
                }

              NSError *error = nil;
              if (!set_handler_with_consent (type, bundle_identifier, &error))
                {
                  fprintf (stderr,
                           "%s\terror: %s\n",
                           extension.UTF8String,
                           error.localizedDescription.UTF8String ?: "unknown error");
                  return 1;
                }

              printf ("%s\tok\n", extension.UTF8String);
            }

          return 0;
        }

      if ([command isEqualToString:@"reset"])
        {
          if (argc < 4)
            {
              print_usage (stderr);
              return 2;
            }

          NSString *excluded_bundle_identifier = [NSString stringWithUTF8String:argv[2]];

          for (int i = 3; i < argc; i++)
            {
              NSString *extension = [NSString stringWithUTF8String:argv[i]];
              NSString *content_type = content_type_for_extension (extension);
              UTType *type = content_type ? [UTType typeWithIdentifier:content_type] : nil;

              if (type == nil)
                {
                  fprintf (stderr, "%s\terror: unknown content type\n", extension.UTF8String);
                  return 1;
                }

              NSString *current = current_handler_for_content_type (content_type);
              if (![current isEqualToString:excluded_bundle_identifier])
                {
                  printf ("%s\tunchanged\n", extension.UTF8String);
                  continue;
                }

              NSString *fallback = fallback_bundle_identifier (type, excluded_bundle_identifier);
              if (fallback == nil)
                {
                  fprintf (stderr, "%s\terror: no alternative application\n", extension.UTF8String);
                  return 1;
                }

              NSError *error = nil;
              if (!set_handler_with_consent (type, fallback, &error))
                {
                  fprintf (stderr,
                           "%s\terror: %s\n",
                           extension.UTF8String,
                           error.localizedDescription.UTF8String ?: "unknown error");
                  return 1;
                }

              printf ("%s\trestored\t%s\n", extension.UTF8String, fallback.UTF8String);
            }

          return 0;
        }

      if ([command isEqualToString:@"check"])
        {
          if (argc < 4)
            {
              print_usage (stderr);
              return 2;
            }

          NSString *bundle_identifier = [NSString stringWithUTF8String:argv[2]];
          BOOL all_match = YES;

          for (int i = 3; i < argc; i++)
            {
              NSString *extension = [NSString stringWithUTF8String:argv[i]];
              NSString *content_type = content_type_for_extension (extension);

              if (content_type == nil)
                {
                  printf ("%s\tno-content-type\t-\n", extension.UTF8String);
                  all_match = NO;
                  continue;
                }

              NSString *handler = current_handler_for_content_type (content_type);
              BOOL matches = [handler isEqualToString:bundle_identifier];

              printf ("%s\t%s\t%s\n",
                      extension.UTF8String,
                      matches ? "match" : "mismatch",
                      (handler ?: @"-").UTF8String);

              if (!matches)
                all_match = NO;
            }

          return all_match ? 0 : 1;
        }

      print_usage (stderr);
      return 2;
    }
}
